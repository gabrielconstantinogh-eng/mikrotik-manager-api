BEGIN;

CREATE TABLE provisioning_activations (
    reservation_id BIGINT PRIMARY KEY REFERENCES provisioning_reservations(id) ON DELETE RESTRICT,
    equipment_id BIGINT NOT NULL UNIQUE REFERENCES equipments(id) ON DELETE RESTRICT,
    certificate_id BIGINT NOT NULL REFERENCES provisioning_certificates(id) ON DELETE RESTRICT,
    identity VARCHAR(255) NOT NULL CHECK(length(trim(identity))>0),
    first_collected_at TIMESTAMPTZ NOT NULL,
    activated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    activated_by BIGINT REFERENCES users(id) ON DELETE SET NULL
);

-- The broker may authorize a pre-registration TLS connection, but never
-- read the pending password, modify state, or choose arbitrary ports.
CREATE FUNCTION public.mkm_activation_transport_allowed(p_id BIGINT,p_host TEXT)
RETURNS BOOLEAN LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
    SELECT EXISTS(
        SELECT 1 FROM public.provisioning_reservations r
        JOIN public.provisioning_bootstrap_sessions s ON s.reservation_id=r.id
        JOIN public.provisioning_bootstrap_csrs j ON j.reservation_id=r.id
        JOIN public.provisioning_bootstrap_credentials k ON k.reservation_id=r.id
        JOIN public.provisioning_certificates c ON c.id=j.certificate_id AND c.reservation_id=r.id AND c.csr_sha256=j.csr_sha256
        JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
        JOIN public.provisioning_address_pool p ON p.address=r.address
        WHERE r.id=p_id AND host(r.address)=p_host AND r.state='key_received'
          AND s.proven_at IS NOT NULL AND s.aborted_at IS NULL AND s.expires_at>clock_timestamp()
          AND j.reported_at IS NOT NULL AND j.rejected_at IS NULL
          AND c.revoked_at IS NULL AND c.not_before<=clock_timestamp() AND c.not_after>clock_timestamp()
          AND w.desired_state='present' AND w.observed_state='installed' AND p.enabled
          AND NOT EXISTS(SELECT 1 FROM public.equipments e WHERE e.provisioning_reservation_id=r.id)
          AND NOT EXISTS(SELECT 1 FROM public.provisioning_activations a WHERE a.reservation_id=r.id)
    )
$$;
REVOKE ALL ON FUNCTION public.mkm_activation_transport_allowed(BIGINT,TEXT) FROM PUBLIC;

-- Serialize expiry with final activation; repeat the eligibility check after
-- taking the session lock, in a fresh READ COMMITTED statement.
CREATE OR REPLACE FUNCTION public.mkm_bootstrap_expire()
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE item RECORD; n INTEGER:=0;
BEGIN
    FOR item IN SELECT s.reservation_id FROM public.provisioning_bootstrap_sessions s
        WHERE s.aborted_at IS NULL AND s.expires_at<=clock_timestamp()
          AND (s.proven_at IS NULL OR EXISTS(SELECT 1 FROM public.provisioning_bootstrap_credentials k
                WHERE k.reservation_id=s.reservation_id))
          AND NOT EXISTS(SELECT 1 FROM public.equipments e WHERE e.provisioning_reservation_id=s.reservation_id)
        FOR UPDATE OF s SKIP LOCKED
    LOOP
        UPDATE public.provisioning_bootstrap_sessions s SET aborted_at=clock_timestamp()
        WHERE s.reservation_id=item.reservation_id AND s.aborted_at IS NULL
          AND s.expires_at<=clock_timestamp()
          AND NOT EXISTS(SELECT 1 FROM public.provisioning_activations a WHERE a.reservation_id=s.reservation_id)
          AND NOT EXISTS(SELECT 1 FROM public.equipments e WHERE e.provisioning_reservation_id=s.reservation_id);
        IF FOUND THEN
            UPDATE public.provisioning_wireguard_peers SET desired_state='absent' WHERE reservation_id=item.reservation_id AND desired_state='present';
            INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
                VALUES('provisioning.bootstrap_expired','provisioning',item.reservation_id,'{}'::jsonb);
            n:=n+1;
        END IF;
    END LOOP;
    RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.mkm_bootstrap_prove(p_id BIGINT,p_source INET,p_hash BYTEA)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog,public AS $$
DECLARE b public.provisioning_bootstrap_sessions%ROWTYPE;
BEGIN
    SELECT s.* INTO b FROM public.provisioning_bootstrap_sessions s
    JOIN public.provisioning_reservations r ON r.id=s.reservation_id
    JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
    JOIN public.provisioning_address_pool p ON p.address=r.address
    WHERE s.reservation_id=p_id AND r.address=p_source
      AND s.proof_hash=p_hash AND s.aborted_at IS NULL
      AND s.expires_at>clock_timestamp() AND r.state='key_received'
      AND w.desired_state='present' AND w.observed_state='installed' AND p.enabled
      AND NOT EXISTS(SELECT 1 FROM public.provisioning_activations a WHERE a.reservation_id=p_id)
    FOR UPDATE OF s;
    IF NOT FOUND THEN RETURN FALSE; END IF;
    IF EXISTS(SELECT 1 FROM public.provisioning_activations a WHERE a.reservation_id=p_id) THEN RETURN FALSE; END IF;
    IF b.proven_at IS NULL THEN
        UPDATE public.provisioning_bootstrap_sessions SET proven_at=clock_timestamp()
          WHERE reservation_id=p_id;
        INSERT INTO public.audit_logs(action,entity_type,entity_id,details,ip_address)
          VALUES('provisioning.tunnel_proven','provisioning',p_id,'{}'::jsonb,p_source);
    END IF;
    RETURN TRUE;
END $$;

INSERT INTO schema_migrations(version) VALUES('015_provisioning_activation.sql');
COMMIT;
