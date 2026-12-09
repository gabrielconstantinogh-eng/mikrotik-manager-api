BEGIN;
CREATE TABLE provisioning_bootstrap_credentials (
    reservation_id BIGINT PRIMARY KEY REFERENCES provisioning_reservations(id) ON DELETE RESTRICT,
    username VARCHAR(32) NOT NULL CHECK(username='mkm-monitor'),
    password_ciphertext BYTEA NOT NULL CHECK(octet_length(password_ciphertext)=43),
    password_nonce BYTEA NOT NULL CHECK(octet_length(password_nonce)=12),
    password_auth_tag BYTEA NOT NULL CHECK(octet_length(password_auth_tag)=16)
);
CREATE TABLE provisioning_bootstrap_csrs (
    reservation_id BIGINT PRIMARY KEY REFERENCES provisioning_bootstrap_sessions(reservation_id) ON DELETE RESTRICT,
    csr_pem TEXT NOT NULL CHECK(octet_length(csr_pem) BETWEEN 100 AND 8192),
    csr_sha256 CHAR(64) NOT NULL UNIQUE CHECK(csr_sha256 ~ '^[a-f0-9]{64}$'),
    certificate_id BIGINT UNIQUE REFERENCES provisioning_certificates(id) ON DELETE RESTRICT,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
    rejected_at TIMESTAMPTZ,
    reported_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CHECK(reported_at IS NULL OR certificate_id IS NOT NULL)
);

-- Invoked only by the authenticated tunnel listener. No credentials returned.
CREATE FUNCTION public.mkm_bootstrap_csr(p_id BIGINT,p_source INET,p_hash BYTEA,
    p_csr TEXT,p_csr_hash TEXT,p_report TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE j public.provisioning_bootstrap_csrs%ROWTYPE;
        c public.provisioning_certificates%ROWTYPE;
BEGIN
    PERFORM 1 FROM public.provisioning_bootstrap_sessions s
      JOIN public.provisioning_reservations r ON r.id=s.reservation_id
      JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
      JOIN public.provisioning_address_pool p ON p.address=r.address
      JOIN public.provisioning_bootstrap_credentials k ON k.reservation_id=r.id
      WHERE s.reservation_id=p_id AND r.address=p_source AND s.proof_hash=p_hash
        AND s.proven_at IS NOT NULL AND s.aborted_at IS NULL AND s.expires_at>clock_timestamp()
        AND r.state='key_received' AND w.desired_state='present' AND w.observed_state='installed' AND p.enabled
        AND NOT EXISTS(SELECT 1 FROM public.equipments e WHERE e.provisioning_reservation_id=p_id)
      FOR UPDATE OF s;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF p_report IS NULL THEN
        INSERT INTO public.provisioning_bootstrap_csrs(reservation_id,csr_pem,csr_sha256)
          VALUES(p_id,p_csr,p_csr_hash) ON CONFLICT(reservation_id) DO NOTHING;
    END IF;
    SELECT * INTO j FROM public.provisioning_bootstrap_csrs WHERE reservation_id=p_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF p_report IS NULL AND (j.csr_sha256<>p_csr_hash OR j.csr_pem<>p_csr) THEN
        RETURN jsonb_build_object('status','csr_conflict');
    END IF;
    IF j.rejected_at IS NOT NULL THEN RETURN jsonb_build_object('status','rejected'); END IF;
    IF j.certificate_id IS NULL THEN
        IF p_report IS NOT NULL THEN RETURN NULL; END IF;
        RETURN jsonb_build_object('status','pending');
    END IF;
    SELECT * INTO c FROM public.provisioning_certificates WHERE id=j.certificate_id
      AND reservation_id=p_id AND csr_sha256=j.csr_sha256 AND revoked_at IS NULL
      AND not_before<=clock_timestamp() AND not_after>clock_timestamp();
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF p_report IS NOT NULL THEN
        IF p_report<>c.fingerprint_sha256 THEN RETURN NULL; END IF;
        IF j.reported_at IS NULL THEN
            UPDATE public.provisioning_bootstrap_csrs SET reported_at=clock_timestamp() WHERE reservation_id=p_id;
            INSERT INTO public.audit_logs(action,entity_type,entity_id,details,ip_address)
              VALUES('provisioning.rest_reported','provisioning',p_id,'{}'::jsonb,p_source);
        END IF;
        RETURN jsonb_build_object('status','rest_reported');
    END IF;
    RETURN jsonb_build_object('status','certificate_ready','certificate',c.certificate_pem,
      'fingerprint',c.fingerprint_sha256);
END $$;
REVOKE ALL ON FUNCTION public.mkm_bootstrap_csr(BIGINT,INET,BYTEA,TEXT,TEXT,TEXT) FROM PUBLIC;

-- The signer receives only public CSR material and creator ID, never credentials.
CREATE FUNCTION public.mkm_bootstrap_sign_jobs()
RETURNS TABLE(reservation_id TEXT,actor_id TEXT,csr TEXT) LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,public AS $$
 SELECT j.reservation_id::text,r.created_by::text,j.csr_pem
 FROM public.provisioning_bootstrap_csrs j JOIN public.provisioning_bootstrap_sessions s USING(reservation_id)
 JOIN public.provisioning_reservations r ON r.id=j.reservation_id
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
 JOIN public.provisioning_address_pool p ON p.address=r.address
 WHERE j.certificate_id IS NULL AND j.rejected_at IS NULL AND j.attempts<3
   AND s.proven_at IS NOT NULL AND s.aborted_at IS NULL AND s.expires_at>clock_timestamp()
   AND r.state='key_received' AND w.desired_state='present' AND w.observed_state='installed' AND p.enabled
   AND NOT EXISTS(SELECT 1 FROM public.equipments e WHERE e.provisioning_reservation_id=j.reservation_id)
 ORDER BY j.created_at LIMIT 4
$$;
REVOKE ALL ON FUNCTION public.mkm_bootstrap_sign_jobs() FROM PUBLIC;

CREATE FUNCTION public.mkm_bootstrap_sign_result(p_id BIGINT,p_cert BIGINT,p_reject BOOLEAN)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
    PERFORM 1 FROM public.provisioning_bootstrap_sessions s
      JOIN public.provisioning_wireguard_peers w USING(reservation_id)
      JOIN public.provisioning_reservations r ON r.id=s.reservation_id
      JOIN public.provisioning_address_pool p ON p.address=r.address
      WHERE s.reservation_id=p_id AND s.proven_at IS NOT NULL AND s.aborted_at IS NULL
        AND s.expires_at>clock_timestamp() AND w.desired_state='present' AND w.observed_state='installed'
        AND r.state='key_received' AND p.enabled
        AND NOT EXISTS(SELECT 1 FROM public.equipments e WHERE e.provisioning_reservation_id=p_id)
      FOR UPDATE OF s;
    IF NOT FOUND THEN RETURN FALSE; END IF;
    IF p_cert IS NOT NULL THEN
        UPDATE public.provisioning_bootstrap_csrs j SET certificate_id=p_cert
        WHERE j.reservation_id=p_id AND j.certificate_id IS NULL AND j.rejected_at IS NULL
          AND EXISTS(SELECT 1 FROM public.provisioning_certificates c WHERE c.id=p_cert
             AND c.reservation_id=p_id AND c.csr_sha256=j.csr_sha256 AND c.revoked_at IS NULL
             AND c.not_before<=clock_timestamp() AND c.not_after>clock_timestamp());
    ELSE
        UPDATE public.provisioning_bootstrap_csrs SET attempts=LEAST(attempts+1,3),
          rejected_at=CASE WHEN p_reject OR attempts>=2 THEN clock_timestamp() ELSE NULL END
        WHERE reservation_id=p_id AND certificate_id IS NULL AND rejected_at IS NULL;
    END IF;
    RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.mkm_bootstrap_sign_result(BIGINT,BIGINT,BOOLEAN) FROM PUBLIC;

-- Stage 6B sessions are temporary until the future activation transaction.
-- Preserve 6A behavior for older sessions; do not revoke equipment already bound.
CREATE OR REPLACE FUNCTION public.mkm_bootstrap_expire()
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE item RECORD; n INTEGER:=0;
BEGIN
    FOR item IN SELECT s.reservation_id FROM public.provisioning_bootstrap_sessions s
        WHERE s.aborted_at IS NULL AND s.expires_at<=clock_timestamp()
          AND (s.proven_at IS NULL OR EXISTS(SELECT 1 FROM public.provisioning_bootstrap_credentials k
                WHERE k.reservation_id=s.reservation_id))
          AND NOT EXISTS(SELECT 1 FROM public.equipments e WHERE e.provisioning_reservation_id=s.reservation_id)
        FOR UPDATE OF s
    LOOP
        UPDATE public.provisioning_bootstrap_sessions SET aborted_at=clock_timestamp() WHERE reservation_id=item.reservation_id;
        UPDATE public.provisioning_wireguard_peers SET desired_state='absent' WHERE reservation_id=item.reservation_id AND desired_state='present';
        INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
            VALUES('provisioning.bootstrap_expired','provisioning',item.reservation_id,'{}'::jsonb);
        n:=n+1;
    END LOOP;
    RETURN n;
END $$;
INSERT INTO schema_migrations(version) VALUES('014_bootstrap_certificate_delivery.sql');
COMMIT;
