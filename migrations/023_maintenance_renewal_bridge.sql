BEGIN;
-- SSH enrollment is explicit DBA opt-in; no token or hash exists for this mode.
ALTER TABLE public.provisioning_renewal_credentials
 ALTER COLUMN credential_hash DROP NOT NULL,
 ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'http',
 ADD CONSTRAINT renewal_auth_method_check CHECK (
 (auth_method='http' AND credential_hash IS NOT NULL) OR
 (auth_method='ssh' AND credential_hash IS NULL));

-- Internal authorization helpers. Neither is granted to runtime roles.
CREATE FUNCTION public.mkm_renewal_authorized(p_id BIGINT) RETURNS BOOLEAN
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.provisioning_renewal_credentials k
 WHERE k.reservation_id=p_id AND k.revoked_at IS NULL AND
 (k.auth_method='http' OR (k.auth_method='ssh' AND public.mkm_maintenance_target(p_id) IS NOT NULL)))
$$;
REVOKE ALL ON FUNCTION public.mkm_renewal_authorized(BIGINT) FROM PUBLIC;
CREATE FUNCTION public.mkm_renewal_lock_authority(p_id BIGINT,p_method TEXT DEFAULT NULL) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE method TEXT;
BEGIN
 SELECT k.auth_method INTO method FROM public.provisioning_renewal_credentials k
 WHERE k.reservation_id=p_id AND k.revoked_at IS NULL FOR UPDATE;
 IF NOT FOUND OR (p_method IS NOT NULL AND method<>p_method) THEN RETURN false; END IF;
 IF method='http' THEN RETURN true; END IF;
 -- Serialize enrollment changes with submission, issuance and confirmation.
 PERFORM 1 FROM public.provisioning_maintenance_ssh s
 JOIN public.provisioning_activations a ON a.reservation_id=s.reservation_id
 JOIN public.provisioning_reservations r ON r.id=a.reservation_id
 JOIN public.equipments e ON e.id=a.equipment_id AND e.provisioning_reservation_id=r.id
 JOIN public.monitoring_settings m ON m.equipment_id=e.id
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
 JOIN public.provisioning_address_pool p ON p.address=r.address
 WHERE s.reservation_id=p_id AND s.revoked_at IS NULL AND r.state='key_received'
 AND e.host=host(r.address) AND m.enabled AND m.rest_port=8443 AND p.enabled
 AND w.desired_state='present' AND w.observed_state='installed'
 FOR UPDATE OF s,r,a,e,m,w,p;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.mkm_renewal_lock_authority(BIGINT,TEXT) FROM PUBLIC;


CREATE OR REPLACE FUNCTION public.mkm_renewal_request(p_id BIGINT,p_source INET,p_hash BYTEA,
    p_job BIGINT,p_csr TEXT,p_csr_hash TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE job BIGINT; existing public.provisioning_renewal_csrs%ROWTYPE;
BEGIN
    IF p_id IS NULL OR p_source IS NULL OR p_hash IS NULL OR octet_length(p_hash)<>32
       OR NOT ((p_job IS NULL AND p_csr IS NULL AND p_csr_hash IS NULL)
           OR (p_job IS NOT NULL AND p_csr IS NOT NULL AND p_csr_hash IS NOT NULL))
    THEN RETURN NULL; END IF;
    PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
    PERFORM 1 FROM public.provisioning_renewal_credentials k
      JOIN public.provisioning_activations a ON a.reservation_id=k.reservation_id
      JOIN public.provisioning_reservations r ON r.id=a.reservation_id
      JOIN public.equipments e ON e.id=a.equipment_id AND e.provisioning_reservation_id=r.id
      JOIN public.monitoring_settings m ON m.equipment_id=e.id
      JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
      JOIN public.provisioning_address_pool p ON p.address=r.address
      WHERE k.reservation_id=p_id AND k.auth_method='http' AND k.credential_hash=p_hash AND k.revoked_at IS NULL
        AND r.address=p_source AND r.state='key_received' AND e.host=host(r.address)
        AND m.enabled AND m.rest_port=8443 AND p.enabled
        AND w.desired_state='present' AND w.observed_state='installed'
      FOR UPDATE OF k;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT j.id INTO job FROM public.provisioning_certificate_renewals j
      JOIN public.mkm_renewal_eligible v ON v.reservation_id=j.reservation_id
        AND v.certificate_id=j.previous_certificate_id
      WHERE j.reservation_id=p_id AND j.superseded_at IS NULL;
    IF NOT FOUND THEN
        IF p_job IS NULL THEN RETURN jsonb_build_object('status','idle'); END IF;
        RETURN NULL;
    END IF;
    IF p_job IS NOT NULL AND p_job<>job THEN RETURN NULL; END IF;
    IF p_job IS NOT NULL THEN
        IF octet_length(p_csr) NOT BETWEEN 100 AND 8192 OR p_csr_hash !~ '^[a-f0-9]{64}$'
        THEN RETURN NULL; END IF;
        -- A hash conflict on another job must not expose its owner.
        INSERT INTO public.provisioning_renewal_csrs(renewal_id,csr_pem,csr_sha256)
          VALUES(job,p_csr,p_csr_hash) ON CONFLICT DO NOTHING;
        IF FOUND THEN
            INSERT INTO public.audit_logs(action,entity_type,entity_id,details,ip_address)
              VALUES('provisioning.renewal_csr_received','provisioning',p_id,
                     jsonb_build_object('renewal_id',job::text),p_source);
        END IF;
    END IF;
    SELECT * INTO existing FROM public.provisioning_renewal_csrs WHERE renewal_id=job;
    IF FOUND THEN
        IF p_job IS NOT NULL AND (existing.csr_sha256<>p_csr_hash OR existing.csr_pem<>p_csr)
        THEN RETURN jsonb_build_object('status','csr_conflict'); END IF;
        IF existing.rejected_at IS NOT NULL THEN RETURN jsonb_build_object('status','rejected','id',job::text); END IF;
        RETURN jsonb_build_object('status','pending','id',job::text);
    END IF;
    IF p_job IS NOT NULL THEN RETURN jsonb_build_object('status','csr_conflict'); END IF;
    RETURN jsonb_build_object('status','csr_required','id',job::text);
END $$;

CREATE OR REPLACE FUNCTION public.mkm_renewal_poll(p_id BIGINT,p_source INET,p_hash BYTEA,p_job BIGINT)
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
 WHERE k.reservation_id=p_id AND k.auth_method='http' AND k.credential_hash=p_hash AND k.revoked_at IS NULL
 AND r.address=p_source AND r.state='key_received' AND e.host=host(r.address)
 AND m.enabled AND m.rest_port=8443 AND p.enabled AND w.desired_state='present' AND w.observed_state='installed'
 FOR UPDATE OF k;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT x.* INTO j FROM public.provisioning_certificate_renewals x
 JOIN public.provisioning_renewal_csrs s ON s.renewal_id=x.id WHERE x.id=p_job AND x.reservation_id=p_id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF j.new_certificate_id IS NULL THEN
   IF EXISTS(SELECT 1 FROM public.provisioning_renewal_csrs s WHERE s.renewal_id=p_job AND s.rejected_at IS NOT NULL)
   THEN RETURN jsonb_build_object('status','rejected','id',p_job::text); END IF;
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

CREATE OR REPLACE FUNCTION public.mkm_renewal_sign_jobs()
RETURNS TABLE(renewal_id TEXT,reservation_id TEXT,address TEXT,csr TEXT,csr_hash TEXT)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT j.id::text,j.reservation_id::text,host(r.address),s.csr_pem,s.csr_sha256::text
 FROM public.provisioning_certificate_renewals j
 JOIN public.provisioning_renewal_csrs s ON s.renewal_id=j.id
 JOIN public.mkm_renewal_eligible v ON v.reservation_id=j.reservation_id AND v.certificate_id=j.previous_certificate_id
 JOIN public.provisioning_reservations r ON r.id=j.reservation_id
 JOIN public.provisioning_renewal_credentials k ON k.reservation_id=r.id
 WHERE j.superseded_at IS NULL AND j.new_certificate_id IS NULL AND k.revoked_at IS NULL
   AND public.mkm_renewal_authorized(j.reservation_id)
   AND s.rejected_at IS NULL AND s.next_attempt_at<=clock_timestamp()
 ORDER BY s.submitted_at,j.id LIMIT 4
$$;

CREATE OR REPLACE FUNCTION public.mkm_renewal_store(p_job BIGINT,p_id BIGINT,p_host TEXT,p_csr_hash TEXT,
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
 IF NOT public.mkm_renewal_lock_authority(p_id) THEN RETURN 'ineligible'; END IF;
 SELECT x.* INTO j FROM public.provisioning_certificate_renewals x
 JOIN public.provisioning_renewal_csrs s ON s.renewal_id=x.id
 WHERE x.id=p_job AND x.reservation_id=p_id AND x.superseded_at IS NULL AND s.csr_sha256=p_csr_hash FOR UPDATE OF x;
 IF NOT FOUND THEN RETURN 'ineligible'; END IF;
 IF j.new_certificate_id IS NOT NULL THEN RETURN 'already_issued'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.provisioning_renewal_csrs s WHERE s.renewal_id=p_job
   AND s.rejected_at IS NULL AND s.next_attempt_at<=clock_timestamp()) THEN RETURN 'ineligible'; END IF;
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

CREATE OR REPLACE FUNCTION public.mkm_renewal_failure(p_job BIGINT,p_id BIGINT,p_hash TEXT,p_code TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE n INTEGER; terminal BOOLEAN; delay INTERVAL;
BEGIN
 IF p_job IS NULL OR p_id IS NULL OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$'
 OR p_code IS NULL OR p_code NOT IN ('CSR_INVALID','KEY_REUSED','SIGNER_FAILURE','STORE_CONFLICT','STORE_INVALID')
 THEN RETURN 'ignored'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 IF NOT public.mkm_renewal_lock_authority(p_id) THEN RETURN 'ignored'; END IF;
 SELECT s.attempts INTO n FROM public.provisioning_renewal_csrs s
 JOIN public.provisioning_certificate_renewals j ON j.id=s.renewal_id
 JOIN public.mkm_renewal_eligible v ON v.reservation_id=j.reservation_id AND v.certificate_id=j.previous_certificate_id
 JOIN public.provisioning_renewal_credentials k ON k.reservation_id=j.reservation_id
 WHERE j.id=p_job AND j.reservation_id=p_id AND s.csr_sha256=p_hash
 AND j.superseded_at IS NULL AND j.new_certificate_id IS NULL AND k.revoked_at IS NULL
 AND s.rejected_at IS NULL AND s.next_attempt_at<=clock_timestamp()
 FOR UPDATE OF s,k,j;
 IF NOT FOUND THEN RETURN 'ignored'; END IF;
 n:=n+1;
 terminal:=n>=5 OR p_code IN ('CSR_INVALID','KEY_REUSED','STORE_INVALID');
 delay:=CASE n WHEN 1 THEN interval '1 minute' WHEN 2 THEN interval '5 minutes'
              WHEN 3 THEN interval '15 minutes' ELSE interval '1 hour' END;
 UPDATE public.provisioning_renewal_csrs SET attempts=n,failure_code=p_code,
    next_attempt_at=clock_timestamp()+delay,
    rejected_at=CASE WHEN terminal THEN clock_timestamp() ELSE NULL END
 WHERE renewal_id=p_job;
 INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
 VALUES(CASE WHEN terminal THEN 'provisioning.renewal_rejected' ELSE 'provisioning.renewal_retry_scheduled' END,
   'provisioning',p_id,jsonb_build_object('renewal_id',p_job::text,'attempt',n,'code',p_code));
 RETURN CASE WHEN terminal THEN 'rejected' ELSE 'retry' END;
END $$;

CREATE OR REPLACE FUNCTION public.mkm_renewal_recover(p_id BIGINT,p_job BIGINT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE old_cert BIGINT; new_job BIGINT;
BEGIN
 IF p_id IS NULL OR p_job IS NULL THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 IF NOT public.mkm_renewal_lock_authority(p_id) THEN RETURN NULL; END IF;
 SELECT j.previous_certificate_id INTO old_cert
 FROM public.provisioning_certificate_renewals j
 JOIN public.provisioning_renewal_csrs s ON s.renewal_id=j.id
 WHERE j.id=p_job AND j.reservation_id=p_id AND j.superseded_at IS NULL
   AND j.new_certificate_id IS NULL AND s.rejected_at IS NOT NULL
 FOR UPDATE OF j,s;
 IF NOT FOUND THEN RETURN NULL; END IF;
 -- Lock eligibility rows against concurrent configuration/credential changes.
 PERFORM 1 FROM public.provisioning_renewal_credentials k
 JOIN public.provisioning_reservations r ON r.id=k.reservation_id
 JOIN public.provisioning_activations a ON a.reservation_id=r.id
 JOIN public.equipments e ON e.id=a.equipment_id AND e.provisioning_reservation_id=r.id
 JOIN public.monitoring_settings m ON m.equipment_id=e.id
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
 JOIN public.provisioning_address_pool p ON p.address=r.address
 JOIN public.provisioning_certificates c ON c.id=old_cert AND c.reservation_id=r.id
 WHERE r.id=p_id AND k.revoked_at IS NULL
 FOR UPDATE OF k,r,e,m,w,p,c;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.mkm_renewal_eligible v WHERE v.reservation_id=p_id AND v.certificate_id=old_cert)
 OR NOT EXISTS(SELECT 1 FROM public.provisioning_certificates c WHERE c.id=old_cert AND c.not_after>clock_timestamp())
 THEN RETURN NULL; END IF;
 UPDATE public.provisioning_certificate_renewals SET superseded_at=clock_timestamp() WHERE id=p_job;
 INSERT INTO public.provisioning_certificate_renewals(reservation_id,previous_certificate_id,replaces_renewal_id)
 VALUES(p_id,old_cert,p_job) RETURNING id INTO new_job;
 INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
 VALUES('provisioning.renewal_recovered','provisioning',p_id,
 jsonb_build_object('previous_renewal_id',p_job::text,'renewal_id',new_job::text,
 'previous_certificate_id',old_cert::text,'database_session_user',session_user));
 RETURN new_job::text;
END $$;

CREATE OR REPLACE VIEW public.mkm_renewal_verification_candidate AS
 SELECT j.id::text AS renewal_id,j.reservation_id::text AS reservation_id,
        a.equipment_id::text AS equipment_id,e.host,m.username,
        encode(m.password_ciphertext,'hex') AS ciphertext,
        encode(m.password_nonce,'hex') AS nonce,encode(m.password_auth_tag,'hex') AS auth_tag,
        j.previous_certificate_id::text AS previous_certificate_id,
        j.new_certificate_id::text AS new_certificate_id,
        n.fingerprint_sha256::text AS fingerprint,old.fingerprint_sha256::text AS previous_fingerprint,
        j.issued_at,n.not_before,n.not_after,old.not_after AS previous_not_after,
        k.auth_method, (SELECT s2.host_fingerprint FROM public.provisioning_maintenance_ssh s2
         WHERE s2.reservation_id=r.id AND k.auth_method='ssh') AS maintenance_pin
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
   AND k.revoked_at IS NULL AND public.mkm_renewal_authorized(r.id) AND r.state='key_received' AND e.host=host(r.address)
   AND m.enabled AND m.rest_port=8443 AND m.password_ciphertext IS NOT NULL AND p.enabled
   AND w.desired_state='present' AND w.observed_state='installed'
   AND old.revoked_at IS NULL AND n.revoked_at IS NULL AND n.not_before<=clock_timestamp() AND n.not_after>clock_timestamp()
   AND NOT EXISTS(SELECT 1 FROM public.provisioning_certificates other
     WHERE other.reservation_id=r.id AND other.id NOT IN(old.id,n.id)
       AND other.revoked_at IS NULL AND other.not_after>clock_timestamp());

CREATE OR REPLACE FUNCTION public.mkm_renewal_confirm(p_id BIGINT,p_job BIGINT,p_snapshot TEXT,p_fingerprint TEXT,p_started TIMESTAMPTZ)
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
 IF NOT public.mkm_renewal_lock_authority(p_id) THEN RETURN 'ineligible'; END IF;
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


-- Only the trusted maintenance principal submits public CSR and fetches the
-- exact current job. No HTTP source, token, CA key or REST credentials.
CREATE FUNCTION public.mkm_maintenance_renewal(p_id BIGINT,p_job BIGINT,p_csr TEXT,p_hash TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE j public.provisioning_certificate_renewals%ROWTYPE; s public.provisioning_renewal_csrs%ROWTYPE;
 c public.provisioning_certificates%ROWTYPE; old_fp TEXT; info JSONB;
BEGIN
 IF p_id IS NULL OR NOT ((p_csr IS NULL AND p_hash IS NULL) OR
 (p_job IS NOT NULL AND p_csr IS NOT NULL AND p_hash IS NOT NULL AND
 octet_length(p_csr) BETWEEN 100 AND 8192 AND p_hash ~ '^[a-f0-9]{64}$')) THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 IF NOT public.mkm_renewal_lock_authority(p_id,'ssh') THEN RETURN NULL; END IF;
 SELECT x.* INTO j FROM public.provisioning_certificate_renewals x
 WHERE x.reservation_id=p_id AND x.superseded_at IS NULL AND x.confirmed_at IS NULL
 AND (p_job IS NULL OR x.id=p_job)
 AND ((x.new_certificate_id IS NULL AND EXISTS(SELECT 1 FROM public.mkm_renewal_eligible v
      WHERE v.reservation_id=p_id AND v.certificate_id=x.previous_certificate_id))
 OR (x.new_certificate_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.mkm_renewal_verification_candidate v
      WHERE v.reservation_id=p_id::text AND v.renewal_id=x.id::text)))
 ORDER BY x.id DESC LIMIT 1 FOR UPDATE OF x;
 IF NOT FOUND THEN
  IF p_job IS NULL THEN RETURN jsonb_build_object('status','idle'); END IF;
  RETURN NULL;
 END IF;
 SELECT fingerprint_sha256::text INTO old_fp FROM public.provisioning_certificates
 WHERE id=j.previous_certificate_id AND reservation_id=p_id;
 info:=jsonb_build_object('id',j.id::text,'previous_fingerprint',old_fp);
 IF p_csr IS NOT NULL AND j.new_certificate_id IS NULL THEN
  INSERT INTO public.provisioning_renewal_csrs(renewal_id,csr_pem,csr_sha256)
  VALUES(j.id,p_csr,p_hash) ON CONFLICT DO NOTHING;
  IF FOUND THEN
   INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
   VALUES('provisioning.renewal_csr_received','provisioning',p_id,
   jsonb_build_object('renewal_id',j.id::text,'transport','ssh'));
  END IF;
 END IF;
 SELECT * INTO s FROM public.provisioning_renewal_csrs WHERE renewal_id=j.id;
 IF NOT FOUND THEN
  IF p_csr IS NOT NULL THEN RETURN jsonb_build_object('status','csr_conflict'); END IF;
  RETURN info||jsonb_build_object('status','csr_required');
 END IF;
 IF p_csr IS NOT NULL AND (s.csr_sha256<>p_hash OR s.csr_pem<>p_csr) THEN
  RETURN jsonb_build_object('status','csr_conflict'); END IF;
 info:=info||jsonb_build_object('csr_hash',s.csr_sha256::text);
 IF s.rejected_at IS NOT NULL THEN RETURN info||jsonb_build_object('status','rejected'); END IF;
 IF j.new_certificate_id IS NULL THEN RETURN info||jsonb_build_object('status','pending'); END IF;
 SELECT * INTO c FROM public.provisioning_certificates WHERE id=j.new_certificate_id
 AND reservation_id=p_id AND csr_sha256=s.csr_sha256 AND revoked_at IS NULL
 AND not_before<=clock_timestamp() AND not_after>clock_timestamp();
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN info||jsonb_build_object('status','certificate_ready','certificate',c.certificate_pem,'fingerprint',c.fingerprint_sha256::text);
END $$;
REVOKE ALL ON FUNCTION public.mkm_maintenance_renewal(BIGINT,BIGINT,TEXT,TEXT) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('023_maintenance_renewal_bridge.sql');
COMMIT;
