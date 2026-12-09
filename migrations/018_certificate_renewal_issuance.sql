BEGIN;
ALTER TABLE public.provisioning_certificate_renewals
    ADD COLUMN new_certificate_id BIGINT UNIQUE,
    ADD COLUMN issued_at TIMESTAMPTZ,
    ADD CONSTRAINT renewal_new_certificate_fk FOREIGN KEY (reservation_id,new_certificate_id)
        REFERENCES public.provisioning_certificates(reservation_id,id) ON DELETE RESTRICT,
    ADD CONSTRAINT renewal_issuance_consistency CHECK (
        (new_certificate_id IS NULL AND issued_at IS NULL) OR
        (new_certificate_id IS NOT NULL AND issued_at IS NOT NULL AND new_certificate_id<>previous_certificate_id));

-- Only the signer may enumerate pending public CSR material. No credentials.
CREATE FUNCTION public.mkm_renewal_sign_jobs()
RETURNS TABLE(renewal_id TEXT,reservation_id TEXT,address TEXT,csr TEXT,csr_hash TEXT)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT j.id::text,j.reservation_id::text,host(r.address),s.csr_pem,s.csr_sha256::text
 FROM public.provisioning_certificate_renewals j
 JOIN public.provisioning_renewal_csrs s ON s.renewal_id=j.id
 JOIN public.mkm_renewal_eligible v ON v.reservation_id=j.reservation_id AND v.certificate_id=j.previous_certificate_id
 JOIN public.provisioning_reservations r ON r.id=j.reservation_id
 JOIN public.provisioning_renewal_credentials k ON k.reservation_id=r.id
 WHERE j.new_certificate_id IS NULL AND k.revoked_at IS NULL
 ORDER BY s.submitted_at,j.id LIMIT 4
$$;
REVOKE ALL ON FUNCTION public.mkm_renewal_sign_jobs() FROM PUBLIC;

-- Only the trusted signer calls this with independently validated OpenSSL output.
-- Signing outside the DB transaction is safe: only the winning committed result is deliverable.
CREATE FUNCTION public.mkm_renewal_store(p_job BIGINT,p_id BIGINT,p_host TEXT,p_csr_hash TEXT,
 p_spki TEXT,p_fingerprint TEXT,p_serial TEXT,p_pem TEXT,p_before TIMESTAMPTZ,p_after TIMESTAMPTZ)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE j public.provisioning_certificate_renewals%ROWTYPE; new_id BIGINT;
BEGIN
 IF p_job IS NULL OR p_id IS NULL OR p_host IS NULL OR p_csr_hash IS NULL OR p_spki IS NULL
 OR p_fingerprint IS NULL OR p_serial IS NULL OR p_pem IS NULL OR p_before IS NULL OR p_after IS NULL
 OR p_csr_hash !~ '^[a-f0-9]{64}$' OR p_spki !~ '^[a-f0-9]{64}$'
 OR p_fingerprint !~ '^[a-f0-9]{64}$' OR p_serial !~ '^[a-f0-9]{1,40}$'
 OR length(p_pem) NOT BETWEEN 100 AND 16384 THEN RETURN 'invalid'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 SELECT x.* INTO j FROM public.provisioning_certificate_renewals x
 JOIN public.provisioning_renewal_csrs s ON s.renewal_id=x.id
 WHERE x.id=p_job AND x.reservation_id=p_id AND s.csr_sha256=p_csr_hash FOR UPDATE OF x;
 IF NOT FOUND THEN RETURN 'ineligible'; END IF;
 IF j.new_certificate_id IS NOT NULL THEN RETURN 'already_issued'; END IF;
 -- Lock current eligibility rows, then check the one-live-certificate policy again.
 PERFORM 1 FROM public.provisioning_renewal_credentials k
 JOIN public.provisioning_reservations r ON r.id=k.reservation_id
 JOIN public.provisioning_activations a ON a.reservation_id=r.id
 JOIN public.equipments e ON e.id=a.equipment_id AND e.provisioning_reservation_id=r.id
 JOIN public.monitoring_settings m ON m.equipment_id=e.id
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
 JOIN public.provisioning_address_pool p ON p.address=r.address
 JOIN public.provisioning_certificates c ON c.reservation_id=r.id AND c.id=j.previous_certificate_id
 WHERE r.id=p_id AND host(r.address)=p_host AND k.revoked_at IS NULL
 FOR UPDATE OF k,r,e,m,w,p,c;
 IF NOT FOUND THEN RETURN 'ineligible'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.mkm_renewal_eligible v WHERE v.reservation_id=p_id AND v.certificate_id=j.previous_certificate_id)
 OR NOT EXISTS(SELECT 1 FROM public.provisioning_certificates c WHERE c.id=j.previous_certificate_id AND c.not_after>clock_timestamp())
 THEN RETURN 'ineligible'; END IF;
 IF p_before>clock_timestamp() OR p_after<=clock_timestamp()+interval '30 days'
 OR p_after-p_before<>interval '90 days' THEN RETURN 'invalid'; END IF;
 IF EXISTS(SELECT 1 FROM public.provisioning_certificates c WHERE c.spki_sha256=p_spki OR c.csr_sha256=p_csr_hash)
 THEN RETURN 'key_or_csr_reused'; END IF;
 INSERT INTO public.provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by)
 VALUES(p_id,p_csr_hash,p_spki,p_fingerprint,p_serial,p_pem,p_before,p_after,NULL)
 ON CONFLICT DO NOTHING RETURNING id INTO new_id;
 IF NOT FOUND THEN RETURN 'conflict'; END IF;
 UPDATE public.provisioning_certificate_renewals SET new_certificate_id=new_id,issued_at=clock_timestamp() WHERE id=p_job;
 INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
 VALUES('provisioning.renewal_certificate_issued','provisioning',p_id,
 jsonb_build_object('renewal_id',p_job::text,'certificate_id',new_id::text,'fingerprint',p_fingerprint));
 RETURN 'issued';
END $$;
REVOKE ALL ON FUNCTION public.mkm_renewal_store(BIGINT,BIGINT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TIMESTAMPTZ,TIMESTAMPTZ) FROM PUBLIC;

-- Exact-job polling survives overlap. Never expose a certificate from another reservation.
CREATE FUNCTION public.mkm_renewal_poll(p_id BIGINT,p_source INET,p_hash BYTEA,p_job BIGINT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE j public.provisioning_certificate_renewals%ROWTYPE; c public.provisioning_certificates%ROWTYPE;
BEGIN
 IF p_id IS NULL OR p_source IS NULL OR p_hash IS NULL OR octet_length(p_hash)<>32 OR p_job IS NULL THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 PERFORM 1 FROM public.provisioning_renewal_credentials k
 JOIN public.provisioning_activations a ON a.reservation_id=k.reservation_id
 JOIN public.provisioning_reservations r ON r.id=a.reservation_id
 JOIN public.equipments e ON e.id=a.equipment_id AND e.provisioning_reservation_id=r.id
 JOIN public.monitoring_settings m ON m.equipment_id=e.id
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
 JOIN public.provisioning_address_pool p ON p.address=r.address
 WHERE k.reservation_id=p_id AND k.credential_hash=p_hash AND k.revoked_at IS NULL
 AND r.address=p_source AND r.state='key_received' AND e.host=host(r.address)
 AND m.enabled AND m.rest_port=8443 AND p.enabled AND w.desired_state='present' AND w.observed_state='installed'
 FOR UPDATE OF k;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT x.* INTO j FROM public.provisioning_certificate_renewals x
 JOIN public.provisioning_renewal_csrs s ON s.renewal_id=x.id WHERE x.id=p_job AND x.reservation_id=p_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF j.new_certificate_id IS NULL THEN
   IF EXISTS(SELECT 1 FROM public.mkm_renewal_eligible v WHERE v.reservation_id=p_id AND v.certificate_id=j.previous_certificate_id)
   THEN RETURN jsonb_build_object('status','pending','id',p_job::text); END IF;
   RETURN NULL;
 END IF;
 SELECT x.* INTO c FROM public.provisioning_certificates x
 JOIN public.provisioning_renewal_csrs s ON s.renewal_id=j.id AND s.csr_sha256=x.csr_sha256
 WHERE x.id=j.new_certificate_id AND x.reservation_id=p_id AND x.revoked_at IS NULL
 AND x.not_before<=clock_timestamp() AND x.not_after>clock_timestamp();
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('status','certificate_ready','id',p_job::text,'certificate',c.certificate_pem,'fingerprint',c.fingerprint_sha256::text);
END $$;
REVOKE ALL ON FUNCTION public.mkm_renewal_poll(BIGINT,INET,BYTEA,BIGINT) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('018_certificate_renewal_issuance.sql');
COMMIT;
