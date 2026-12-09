BEGIN;
CREATE TABLE provisioning_bootstrap_sessions (
    reservation_id BIGINT PRIMARY KEY REFERENCES provisioning_reservations(id) ON DELETE RESTRICT,
    proof_hash BYTEA NOT NULL UNIQUE CHECK (octet_length(proof_hash)=32),
    expires_at TIMESTAMPTZ NOT NULL,
    proven_at TIMESTAMPTZ,
    aborted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (expires_at > created_at)
);

-- Only the isolated listener can call this function using its restricted role.
-- Source is the actual socket peer, never a forwarded header or body field.
CREATE FUNCTION public.mkm_bootstrap_prove(p_id BIGINT,p_source INET,p_hash BYTEA)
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
    FOR UPDATE OF s;
    IF NOT FOUND THEN RETURN FALSE; END IF;
    IF b.proven_at IS NULL THEN
        UPDATE public.provisioning_bootstrap_sessions SET proven_at=clock_timestamp()
          WHERE reservation_id=p_id;
        INSERT INTO public.audit_logs(action,entity_type,entity_id,details,ip_address)
          VALUES('provisioning.tunnel_proven','provisioning',p_id,'{}'::jsonb,p_source);
    END IF;
    RETURN TRUE;
END $$;
REVOKE ALL ON FUNCTION public.mkm_bootstrap_prove(BIGINT,INET,BYTEA) FROM PUBLIC;

-- Reconciliation expires temporary peers even if the script never completes.
-- Lock sessions first, then change desired state, same order as abort.
CREATE FUNCTION public.mkm_bootstrap_expire()
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public AS $$
DECLARE item RECORD; n INTEGER:=0;
BEGIN
    FOR item IN SELECT reservation_id FROM public.provisioning_bootstrap_sessions
        WHERE proven_at IS NULL AND aborted_at IS NULL AND expires_at<=clock_timestamp()
        FOR UPDATE
    LOOP
        UPDATE public.provisioning_bootstrap_sessions SET aborted_at=clock_timestamp()
            WHERE reservation_id=item.reservation_id;
        UPDATE public.provisioning_wireguard_peers SET desired_state='absent'
            WHERE reservation_id=item.reservation_id AND desired_state='present';
        INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
            VALUES('provisioning.bootstrap_expired','provisioning',item.reservation_id,'{}'::jsonb);
        n:=n+1;
    END LOOP;
    RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.mkm_bootstrap_expire() FROM PUBLIC;
INSERT INTO schema_migrations(version) VALUES('013_provisioning_bootstrap.sql');
COMMIT;
