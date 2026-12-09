BEGIN;
-- Historical intentions and CSRs remain immutable through recovery. Only the
-- live intention is unique per previous certificate.
ALTER TABLE public.provisioning_certificate_renewals
 ADD COLUMN superseded_at TIMESTAMPTZ,
 ADD COLUMN replaces_renewal_id BIGINT UNIQUE REFERENCES public.provisioning_certificate_renewals(id) ON DELETE RESTRICT,
 ADD CONSTRAINT renewal_superseded_unissued CHECK(superseded_at IS NULL OR new_certificate_id IS NULL),
 ADD CONSTRAINT renewal_not_self_replacement CHECK(replaces_renewal_id IS NULL OR replaces_renewal_id<>id);
ALTER TABLE public.provisioning_certificate_renewals
 DROP CONSTRAINT provisioning_certificate_renewals_previous_certificate_id_key;
CREATE UNIQUE INDEX idx_renewal_current_previous_certificate
 ON public.provisioning_certificate_renewals(previous_certificate_id) WHERE superseded_at IS NULL;

CREATE OR REPLACE FUNCTION public.mkm_renewal_candidates()
RETURNS TABLE(reservation_id TEXT) LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,public AS $$
 SELECT v.reservation_id::text FROM public.mkm_renewal_eligible v
 WHERE NOT EXISTS (SELECT 1 FROM public.provisioning_certificate_renewals j
                   WHERE j.previous_certificate_id=v.certificate_id AND j.superseded_at IS NULL)
 ORDER BY v.not_after,v.reservation_id LIMIT 251
$$;

CREATE OR REPLACE FUNCTION public.mkm_renewal_plan(p_id BIGINT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE old_cert BIGINT; job BIGINT;
BEGIN
    -- Same advisory lock as Certificate Service. Recheck after lock acquisition.
    PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
    SELECT v.certificate_id INTO old_cert FROM public.mkm_renewal_eligible v
    WHERE v.reservation_id=p_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    INSERT INTO public.provisioning_certificate_renewals(reservation_id,previous_certificate_id)
      VALUES(p_id,old_cert) ON CONFLICT(previous_certificate_id) WHERE superseded_at IS NULL DO NOTHING
      RETURNING id INTO job;
    IF FOUND THEN
        INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
          VALUES('provisioning.certificate_renewal_planned','provisioning',p_id,
            jsonb_build_object('renewal_id',job::text,'previous_certificate_id',old_cert::text));
        RETURN jsonb_build_object('id',job::text,'created',true);
    END IF;
    SELECT id INTO job FROM public.provisioning_certificate_renewals
      WHERE previous_certificate_id=old_cert AND reservation_id=p_id AND superseded_at IS NULL;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('id',job::text,'created',false);
END $$;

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
      WHERE k.reservation_id=p_id AND k.credential_hash=p_hash AND k.revoked_at IS NULL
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

-- DBA-only. Do not grant this function to API, listener, or signer.
-- The reservation lock serializes with planner/request/store/failure.
CREATE FUNCTION public.mkm_renewal_recover(p_id BIGINT,p_job BIGINT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE old_cert BIGINT; new_job BIGINT;
BEGIN
 IF p_id IS NULL OR p_job IS NULL THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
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
REVOKE ALL ON FUNCTION public.mkm_renewal_recover(BIGINT,BIGINT) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('020_certificate_renewal_recovery.sql');
COMMIT;
