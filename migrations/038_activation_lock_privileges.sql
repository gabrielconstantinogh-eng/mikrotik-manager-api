BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;

-- The lab keeps its historical contract. Only the isolated primary owner
-- may install the new locking function and revoke compatibility writes.
DO $migration$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='037_certificate_early_renewal.sql')
 THEN RAISE EXCEPTION 'Migration 037 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(
 SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $migration$;

-- No credentials returned, no dynamic SQL, no mutation. Caller keeps the
-- original equipment-table and bootstrap-session locks in the same transaction.
CREATE FUNCTION public.mkm_activation_lock_candidate(p_id bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
BEGIN
 IF p_id IS NULL OR p_id<1 THEN RETURN false; END IF;
 PERFORM 1 FROM public.provisioning_reservations r JOIN public.provisioning_bootstrap_sessions s ON s.reservation_id=r.id JOIN public.provisioning_bootstrap_credentials k ON k.reservation_id=r.id JOIN public.provisioning_bootstrap_csrs j ON j.reservation_id=r.id JOIN public.provisioning_certificates c ON c.id=j.certificate_id AND c.reservation_id=r.id AND c.csr_sha256=j.csr_sha256 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id JOIN public.provisioning_address_pool p ON p.address=r.address WHERE r.id=p_id AND r.state='key_received' AND s.proven_at IS NOT NULL AND s.aborted_at IS NULL AND s.expires_at>clock_timestamp() AND j.reported_at IS NOT NULL AND j.rejected_at IS NULL AND c.revoked_at IS NULL AND c.not_before<=clock_timestamp() AND c.not_after>clock_timestamp() AND w.desired_state='present' AND w.observed_state='installed' AND p.enabled AND NOT EXISTS(SELECT 1 FROM public.equipments e WHERE e.provisioning_reservation_id=r.id) AND NOT EXISTS(SELECT 1 FROM public.provisioning_activations a WHERE a.reservation_id=r.id) FOR SHARE OF r,k,j,c,w,p;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.mkm_activation_lock_candidate(bigint) FROM PUBLIC;

DO $acl$
BEGIN
 IF current_database()='mikrotik_manager' THEN
  GRANT EXECUTE ON FUNCTION public.mkm_activation_lock_candidate(bigint) TO mikrotik_manager;
  REVOKE UPDATE(username) ON public.provisioning_bootstrap_credentials FROM mikrotik_manager;
  REVOKE UPDATE(created_at) ON public.provisioning_bootstrap_csrs FROM mikrotik_manager;
  REVOKE UPDATE(created_at) ON public.provisioning_certificates FROM mikrotik_manager;
  IF has_any_column_privilege('mikrotik_manager','public.provisioning_bootstrap_credentials','UPDATE')
  OR has_any_column_privilege('mikrotik_manager','public.provisioning_bootstrap_csrs','UPDATE')
  OR has_any_column_privilege('mikrotik_manager','public.provisioning_certificates','UPDATE')
  THEN RAISE EXCEPTION 'Unexpected residual activation write grants'; END IF;
 END IF;
END $acl$;

INSERT INTO public.schema_migrations(version) VALUES('038_activation_lock_privileges.sql');
COMMIT;
