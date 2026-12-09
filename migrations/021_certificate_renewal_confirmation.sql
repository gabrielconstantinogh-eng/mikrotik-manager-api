BEGIN;
ALTER TABLE public.provisioning_certificate_renewals
 ADD COLUMN confirmed_at TIMESTAMPTZ,
 ADD CONSTRAINT renewal_confirmation_consistency CHECK(confirmed_at IS NULL OR (new_certificate_id IS NOT NULL AND issued_at IS NOT NULL AND confirmed_at>=issued_at AND superseded_at IS NULL));

-- Internal verifier only. Public material plus encrypted monitor credentials.
-- Do not expose this view to HTTP, signer, listener or the broker.
CREATE VIEW public.mkm_renewal_verification_candidate AS
 SELECT j.id::text AS renewal_id,j.reservation_id::text AS reservation_id,
        a.equipment_id::text AS equipment_id,e.host,m.username,
        encode(m.password_ciphertext,'hex') AS ciphertext,
        encode(m.password_nonce,'hex') AS nonce,encode(m.password_auth_tag,'hex') AS auth_tag,
        j.previous_certificate_id::text AS previous_certificate_id,
        j.new_certificate_id::text AS new_certificate_id,
        n.fingerprint_sha256::text AS fingerprint,old.fingerprint_sha256::text AS previous_fingerprint,
        j.issued_at,n.not_before,n.not_after,old.not_after AS previous_not_after
 FROM public.provisioning_certificate_renewals j
 JOIN public.provisioning_activations a ON a.reservation_id=j.reservation_id
 JOIN public.provisioning_reservations r ON r.id=j.reservation_id
 JOIN public.equipments e ON e.id=a.equipment_id AND e.provisioning_reservation_id=r.id
 JOIN public.monitoring_settings m ON m.equipment_id=e.id
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
 JOIN public.provisioning_address_pool p ON p.address=r.address
 JOIN public.provisioning_renewal_credentials k ON k.reservation_id=r.id
 JOIN public.provisioning_renewal_csrs s ON s.renewal_id=j.id
 JOIN public.provisioning_certificates old ON old.id=j.previous_certificate_id AND old.reservation_id=r.id
 JOIN public.provisioning_certificates n ON n.id=j.new_certificate_id AND n.reservation_id=r.id AND n.csr_sha256=s.csr_sha256
 WHERE j.superseded_at IS NULL AND j.confirmed_at IS NULL AND j.issued_at IS NOT NULL
   AND k.revoked_at IS NULL AND r.state='key_received' AND e.host=host(r.address)
   AND m.enabled AND m.rest_port=8443 AND m.password_ciphertext IS NOT NULL AND p.enabled
   AND w.desired_state='present' AND w.observed_state='installed'
   AND old.revoked_at IS NULL AND n.revoked_at IS NULL AND n.not_before<=clock_timestamp() AND n.not_after>clock_timestamp()
   AND NOT EXISTS(SELECT 1 FROM public.provisioning_certificates other
     WHERE other.reservation_id=r.id AND other.id NOT IN(old.id,n.id)
       AND other.revoked_at IS NULL AND other.not_after>clock_timestamp());
REVOKE ALL ON public.mkm_renewal_verification_candidate FROM PUBLIC;

-- Snapshot binds exact credentials, destination, job, and certificates. It is
-- a concurrency check, not cryptographic proof of a network observation.
CREATE FUNCTION public.mkm_renewal_verify_candidate(p_id BIGINT,p_job BIGINT)
RETURNS JSONB LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public SET TimeZone='UTC' AS $$
 SELECT to_jsonb(v)||jsonb_build_object('snapshot',encode(sha256(convert_to(to_jsonb(v)::text,'UTF8')),'hex'))
 FROM public.mkm_renewal_verification_candidate v
 WHERE v.reservation_id=p_id::text AND v.renewal_id=p_job::text
$$;
REVOKE ALL ON FUNCTION public.mkm_renewal_verify_candidate(BIGINT,BIGINT) FROM PUBLIC;

-- Trusted verifier invokes only after fresh, pinned TLS + REST checks. A DB
-- principal with EXECUTE is trusted; SQL alone cannot attest network activity.
CREATE FUNCTION public.mkm_renewal_confirm(p_id BIGINT,p_job BIGINT,p_snapshot TEXT,p_fingerprint TEXT,p_started TIMESTAMPTZ)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE j public.provisioning_certificate_renewals%ROWTYPE; current_candidate JSONB; stamp TIMESTAMPTZ;
BEGIN
 IF p_id IS NULL OR p_job IS NULL OR p_snapshot IS NULL OR p_snapshot !~ '^[a-f0-9]{64}$'
 OR p_fingerprint IS NULL OR p_fingerprint !~ '^[a-f0-9]{64}$' OR p_started IS NULL THEN RETURN 'ineligible'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 SELECT * INTO j FROM public.provisioning_certificate_renewals WHERE id=p_job AND reservation_id=p_id FOR UPDATE;
 IF NOT FOUND THEN RETURN 'ineligible'; END IF;
 IF j.confirmed_at IS NOT NULL THEN
   IF EXISTS(SELECT 1 FROM public.provisioning_certificates c WHERE c.id=j.new_certificate_id AND c.reservation_id=p_id AND c.fingerprint_sha256=p_fingerprint) THEN RETURN 'already_confirmed'; END IF;
   RETURN 'ineligible';
 END IF;
 -- Serialize concurrent updates of relevant current state. Same reservation lock
 -- used by issuance/revocation/recovery; do not hold locks during network I/O.
 PERFORM 1 FROM public.provisioning_renewal_credentials k
 JOIN public.provisioning_reservations r ON r.id=k.reservation_id
 JOIN public.provisioning_activations a ON a.reservation_id=r.id
 JOIN public.equipments e ON e.id=a.equipment_id AND e.provisioning_reservation_id=r.id
 JOIN public.monitoring_settings m ON m.equipment_id=e.id
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
 JOIN public.provisioning_address_pool p ON p.address=r.address
 JOIN public.provisioning_certificates old ON old.id=j.previous_certificate_id AND old.reservation_id=r.id
 JOIN public.provisioning_certificates n ON n.id=j.new_certificate_id AND n.reservation_id=r.id
 JOIN public.provisioning_renewal_csrs s ON s.renewal_id=j.id
 WHERE r.id=p_id FOR UPDATE OF k,r,a,e,m,w,p,old,n,s;
 IF NOT FOUND THEN RETURN 'ineligible'; END IF;
 current_candidate:=public.mkm_renewal_verify_candidate(p_id,p_job);
 stamp:=clock_timestamp();
 IF current_candidate IS NULL OR current_candidate->>'snapshot' IS DISTINCT FROM p_snapshot
 OR current_candidate->>'fingerprint' IS DISTINCT FROM p_fingerprint
 OR p_started>stamp OR p_started<stamp-interval '30 seconds' OR p_started<j.issued_at
 OR (current_candidate->>'not_after')::timestamptz<=stamp
 THEN RETURN 'ineligible'; END IF;
 UPDATE public.provisioning_certificates SET revoked_at=stamp,revoked_by=NULL
 WHERE id=j.previous_certificate_id AND reservation_id=p_id AND revoked_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'renewal previous certificate changed'; END IF;
 UPDATE public.provisioning_certificate_renewals SET confirmed_at=stamp WHERE id=p_job;
 INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
 VALUES('provisioning.renewal_confirmed','provisioning',p_id,
 jsonb_build_object('renewal_id',p_job::text,'previous_certificate_id',j.previous_certificate_id::text,'new_certificate_id',j.new_certificate_id::text,'fingerprint',p_fingerprint));
 RETURN 'confirmed';
END $$;
REVOKE ALL ON FUNCTION public.mkm_renewal_confirm(BIGINT,BIGINT,TEXT,TEXT,TIMESTAMPTZ) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('021_certificate_renewal_confirmation.sql');
COMMIT;
