-- Transaction fragment: run only after ownership transfer in the rehearsal.
-- Explicit allowlist, not GRANT ALL ON ALL TABLES/FUNCTIONS.
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager'
 OR current_setting('port')<>'5432'
 OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
 OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database()
               AND datdba=to_regrole('mkm_primary_owner'))
 THEN RAISE EXCEPTION 'Ownership prerequisite missing'; END IF;
END $guard$;

GRANT CONNECT ON DATABASE mikrotik_manager TO mikrotik_manager;
GRANT USAGE ON SCHEMA public TO mikrotik_manager;
-- Current API, monitor and retention share the same login. This is their
-- combined compatibility allowlist, not the final per-process split.
GRANT SELECT ON public.users TO mikrotik_manager;
GRANT UPDATE(last_login_at) ON public.users TO mikrotik_manager;
GRANT SELECT,INSERT,UPDATE ON public.user_sessions TO mikrotik_manager;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.equipments TO mikrotik_manager;
GRANT INSERT ON public.audit_logs TO mikrotik_manager;
GRANT SELECT,INSERT,UPDATE ON public.monitoring_settings,
 public.monitoring_interfaces,public.monitoring_wireguard_peers,
 public.monitoring_event_state,public.monitoring_events,
 public.monitoring_resource_latest TO mikrotik_manager;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.monitoring_metrics,
 public.monitoring_metric_rollups TO mikrotik_manager;
GRANT SELECT ON public.schema_migrations TO mikrotik_manager;

-- Current provision/activation implementation still uses direct SQL.
-- Pool UPDATE privilege is needed by SELECT FOR UPDATE; restrict it to
-- one column, and keep provisioning disabled until a narrower lock contract.
GRANT SELECT ON public.provisioning_address_pool TO mikrotik_manager;
GRANT UPDATE(enabled) ON public.provisioning_address_pool TO mikrotik_manager;
GRANT SELECT,INSERT,UPDATE ON public.provisioning_reservations TO mikrotik_manager;
GRANT SELECT,INSERT ON public.provisioning_wireguard_peers TO mikrotik_manager;
GRANT UPDATE(desired_state) ON public.provisioning_wireguard_peers TO mikrotik_manager;
GRANT SELECT,INSERT ON public.provisioning_bootstrap_sessions TO mikrotik_manager;
GRANT UPDATE(aborted_at) ON public.provisioning_bootstrap_sessions TO mikrotik_manager;
GRANT SELECT,INSERT,DELETE ON public.provisioning_bootstrap_credentials TO mikrotik_manager;
GRANT SELECT ON public.provisioning_bootstrap_csrs,public.provisioning_certificates TO mikrotik_manager;
-- PostgreSQL row locks require UPDATE on at least one column per locked table.
-- Activation uses FOR SHARE; do not grant writes to credential bytes, CSR,
-- certificate fingerprints, validity, revocation or issuance fields.
-- Compatibility grants: username has a fixed CHECK; created_at is metadata.
-- Replace with a narrowly scoped locking function in the next security review.
GRANT UPDATE(username) ON public.provisioning_bootstrap_credentials TO mikrotik_manager;
GRANT UPDATE(created_at) ON public.provisioning_bootstrap_csrs TO mikrotik_manager;
GRANT UPDATE(created_at) ON public.provisioning_certificates TO mikrotik_manager;
GRANT SELECT,INSERT ON public.provisioning_activations TO mikrotik_manager;
GRANT EXECUTE ON FUNCTION public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea),
 public.mkm_decommission_enqueue(bigint,bigint,text,text),
 public.mkm_decommission_status(bigint),public.mkm_decommission_cleanup(bigint),
 public.mkm_maintenance_readiness(bigint) TO mikrotik_manager;

-- Only sequences owned by tables for which the application may INSERT.
DO $sequences$
DECLARE obj record;
BEGIN
 FOR obj IN
  SELECT DISTINCT n.nspname,s.relname
  FROM pg_class s JOIN pg_namespace n ON n.oid=s.relnamespace
  JOIN pg_depend d ON d.classid='pg_class'::regclass AND d.objid=s.oid
   AND d.refclassid='pg_class'::regclass AND d.deptype IN ('a','i')
  JOIN pg_class t ON t.oid=d.refobjid
  WHERE s.relkind='S' AND n.nspname='public'
   AND has_any_column_privilege('mikrotik_manager',t.oid,'INSERT')
 LOOP
  EXECUTE format('GRANT USAGE ON SEQUENCE %I.%I TO mikrotik_manager',obj.nspname,obj.relname);
 END LOOP;
END $sequences$;

-- No grant of operator management, recovery, worker confirmation,
-- migrations, schema creation, TRUNCATE or ownership.
DO $verify$
BEGIN
 IF has_function_privilege('mikrotik_manager','public.mkm_gateway_claim(bigint,bigint,bytea)','EXECUTE')
 OR has_function_privilege('mikrotik_manager','public.mkm_gateway_end(bigint,text)','EXECUTE')
 OR has_function_privilege('mikrotik_manager','public.mkm_gateway_recover_offline(bigint[],text)','EXECUTE')
 OR has_function_privilege('mikrotik_manager','public.mkm_renewal_confirm(bigint,bigint,text,text,timestamptz)','EXECUTE')
 OR has_any_column_privilege('mikrotik_manager','public.gateway_operators','INSERT,UPDATE')
 OR has_table_privilege('mikrotik_manager','public.gateway_sessions','INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('mikrotik_manager','public.schema_migrations','INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('mikrotik_manager','public.audit_logs','UPDATE,DELETE,TRUNCATE')
 THEN RAISE EXCEPTION 'Unexpected API administrative grants'; END IF;
END $verify$;
