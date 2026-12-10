-- Transaction fragment for the ownership rehearsal; no COMMIT.
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR current_setting('port')<>'5432'
 OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
 OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner'))
 THEN RAISE EXCEPTION 'Ownership prerequisite missing'; END IF;
END $guard$;
DO $roles$
DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY[
 'mkm_primary_wg_agent','mkm_primary_proof','mkm_primary_monitor_transport',
 'mkm_primary_cert_manager','mkm_primary_cert_renewal','mkm_primary_cert_verifier',
 'mkm_primary_renewal_verify','mkm_primary_maintenance','mkm_primary_enrollment',
 'mkm_primary_transport','mkm_primary_decommission','mkm_primary_adoption_verify']
 LOOP
  -- Existing identity is a conflict, never silently reuse it.
  EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',r);
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I',r);
 END LOOP;
END $roles$;
GRANT SELECT(id,address,public_key,state) ON public.provisioning_reservations TO mkm_primary_wg_agent;
GRANT SELECT(address,enabled) ON public.provisioning_address_pool TO mkm_primary_wg_agent;
GRANT SELECT(reservation_id,desired_state,claimed_at),UPDATE(claimed_at,observed_state,error_code,observed_at) ON public.provisioning_wireguard_peers TO mkm_primary_wg_agent;
GRANT EXECUTE ON FUNCTION public.mkm_bootstrap_expire() TO mkm_primary_wg_agent;
GRANT EXECUTE ON FUNCTION public.mkm_bootstrap_prove(bigint,inet,bytea),
 public.mkm_bootstrap_csr(bigint,inet,bytea,text,text,text),
 public.mkm_enrollment_public(bigint,inet,bytea) TO mkm_primary_proof;

GRANT SELECT(id,host,provisioning_reservation_id) ON public.equipments TO mkm_primary_monitor_transport;
GRANT SELECT(equipment_id,enabled,rest_port) ON public.monitoring_settings TO mkm_primary_monitor_transport;
GRANT SELECT(id,address,state) ON public.provisioning_reservations TO mkm_primary_monitor_transport;
GRANT SELECT(reservation_id,desired_state,observed_state) ON public.provisioning_wireguard_peers TO mkm_primary_monitor_transport;
GRANT SELECT(address,enabled) ON public.provisioning_address_pool TO mkm_primary_monitor_transport;
GRANT EXECUTE ON FUNCTION public.mkm_activation_transport_allowed(bigint,text) TO mkm_primary_monitor_transport;

GRANT SELECT(id,address,state) ON public.provisioning_reservations TO mkm_primary_cert_manager;
GRANT SELECT(reservation_id,desired_state,observed_state) ON public.provisioning_wireguard_peers TO mkm_primary_cert_manager;
GRANT SELECT(address,enabled) ON public.provisioning_address_pool TO mkm_primary_cert_manager;
GRANT SELECT ON public.provisioning_certificates TO mkm_primary_cert_manager;
GRANT INSERT(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by),
 UPDATE(revoked_at,revoked_by) ON public.provisioning_certificates TO mkm_primary_cert_manager;
GRANT INSERT(actor_user_id,action,entity_type,entity_id,details) ON public.audit_logs TO mkm_primary_cert_manager;
GRANT EXECUTE ON FUNCTION public.mkm_bootstrap_sign_jobs(),public.mkm_bootstrap_sign_result(bigint,bigint,boolean),
 public.mkm_renewal_candidates(),public.mkm_renewal_plan(bigint),public.mkm_renewal_sign_jobs(),
 public.mkm_renewal_store(bigint,bigint,text,text,text,text,text,text,timestamptz,timestamptz),
 public.mkm_renewal_failure(bigint,bigint,text,text) TO mkm_primary_cert_manager;
GRANT EXECUTE ON FUNCTION public.mkm_renewal_request(bigint,inet,bytea,bigint,text,text),
 public.mkm_renewal_poll(bigint,inet,bytea,bigint) TO mkm_primary_cert_renewal;
GRANT EXECUTE ON FUNCTION public.mkm_renewal_verify_candidate(bigint,bigint),
 public.mkm_renewal_confirm(bigint,bigint,text,text,timestamptz),
 public.mkm_renewal_verification_jobs(bigint),public.mkm_maintenance_schedule_ids(bigint) TO mkm_primary_cert_verifier;
GRANT mkm_primary_cert_verifier TO mkm_primary_renewal_verify WITH INHERIT FALSE, SET TRUE;

GRANT EXECUTE ON FUNCTION public.mkm_maintenance_target(bigint),
 public.mkm_maintenance_renewal(bigint,bigint,text,text),
 public.mkm_maintenance_schedule_ids(bigint),public.mkm_maintenance_confirmed(bigint,bigint) TO mkm_primary_maintenance;
GRANT EXECUTE ON FUNCTION public.mkm_enrollment_next(),public.mkm_enrollment_target(bigint),
 public.mkm_enrollment_publish(bigint,text),public.mkm_enrollment_finish(bigint,text,text,text,timestamptz),
 public.mkm_enrollment_retry(bigint),public.mkm_key_gc_target(bigint),public.mkm_key_gc_next(),
 public.mkm_key_gc_record(bigint,text) TO mkm_primary_enrollment;
GRANT EXECUTE ON FUNCTION public.mkm_gateway_claim(bigint,bigint,bytea),
 public.mkm_gateway_live(bigint),public.mkm_gateway_end(bigint,text),
 public.mkm_gateway_start_allowed() TO mkm_primary_transport;
GRANT EXECUTE ON FUNCTION public.mkm_decommission_next(),public.mkm_decommission_step(bigint,timestamptz) TO mkm_primary_decommission;
GRANT EXECUTE ON FUNCTION public.mkm_adoption_candidate(bigint,bigint),
 public.mkm_adoption_commit(bigint,bigint,text,text,double precision,timestamptz) TO mkm_primary_adoption_verify;

DO $verify$
DECLARE r text;
BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'mkm_primary_%' AND rolname<>'mkm_primary_owner' LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r AND (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit))
  OR pg_has_role(r,'mkm_primary_owner','MEMBER')
  OR has_schema_privilege(r,'public','CREATE')
  OR has_function_privilege(r,'public.mkm_gateway_recover_offline(bigint[],text)','EXECUTE')
  OR has_any_column_privilege(r,'public.users','SELECT')
  OR has_any_column_privilege(r,'public.provisioning_bootstrap_credentials','SELECT')
  OR has_column_privilege(r,'public.monitoring_settings','password_ciphertext','SELECT')
  THEN RAISE EXCEPTION 'Unexpected technical privileges: %',r; END IF;
 END LOOP;
 IF has_function_privilege('mkm_primary_transport','public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea)','EXECUTE')
 OR has_function_privilege('mkm_primary_maintenance','public.mkm_renewal_confirm(bigint,bigint,text,text,timestamptz)','EXECUTE')
 OR has_function_privilege('mkm_primary_cert_renewal','public.mkm_renewal_sign_jobs()','EXECUTE')
 OR has_column_privilege('mkm_primary_wg_agent','public.provisioning_wireguard_peers','desired_state','UPDATE')
 OR has_any_column_privilege('mkm_primary_transport','public.gateway_sessions','SELECT')
 THEN RAISE EXCEPTION 'Technical isolation failed'; END IF;
END $verify$;
\echo MKM_PRIMARY_TECHNICAL_GRANTS_OK
