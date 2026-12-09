BEGIN;
-- Enrollment is a trusted DBA operation only. No plaintext token is stored.
CREATE TABLE public.provisioning_renewal_credentials (
    reservation_id BIGINT PRIMARY KEY REFERENCES public.provisioning_activations(reservation_id) ON DELETE RESTRICT,
    credential_hash BYTEA NOT NULL UNIQUE CHECK(octet_length(credential_hash)=32),
    enrolled_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    revoked_at TIMESTAMPTZ
);
CREATE TABLE public.provisioning_renewal_csrs (
    renewal_id BIGINT PRIMARY KEY REFERENCES public.provisioning_certificate_renewals(id) ON DELETE RESTRICT,
    csr_pem TEXT NOT NULL CHECK(octet_length(csr_pem) BETWEEN 100 AND 8192),
    csr_sha256 CHAR(64) NOT NULL UNIQUE CHECK(csr_sha256 ~ '^[a-f0-9]{64}$'),
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON public.provisioning_renewal_credentials,public.provisioning_renewal_csrs FROM PUBLIC;

-- Internal listener contract: source is the actual tunnel socket IP, never body/header.
-- Discovery: job, CSR and CSR hash all NULL. Submission: all three provided.
-- Does NOT authorize issuance; the future signer must recheck all state and CSR.
CREATE FUNCTION public.mkm_renewal_request(p_id BIGINT,p_source INET,p_hash BYTEA,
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
      WHERE j.reservation_id=p_id;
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
        RETURN jsonb_build_object('status','pending','id',job::text);
    END IF;
    IF p_job IS NOT NULL THEN RETURN jsonb_build_object('status','csr_conflict'); END IF;
    RETURN jsonb_build_object('status','csr_required','id',job::text);
END $$;
REVOKE ALL ON FUNCTION public.mkm_renewal_request(BIGINT,INET,BYTEA,BIGINT,TEXT,TEXT) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('017_certificate_renewal_requests.sql');
COMMIT;
