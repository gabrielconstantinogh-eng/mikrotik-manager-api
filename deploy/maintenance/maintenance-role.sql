BEGIN;
CREATE ROLE mkm_maintenance LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO mkm_maintenance;
GRANT EXECUTE ON FUNCTION public.mkm_maintenance_target(BIGINT) TO mkm_maintenance;
DO $$ DECLARE tbl TEXT; BEGIN
 FOREACH tbl IN ARRAY ARRAY['provisioning_maintenance_ssh','provisioning_certificates','provisioning_renewal_credentials','provisioning_renewal_csrs','equipments','monitoring_settings','users'] LOOP
  IF has_any_column_privilege('mkm_maintenance','public.'||tbl,'SELECT')
  OR has_any_column_privilege('mkm_maintenance','public.'||tbl,'INSERT')
  OR has_any_column_privilege('mkm_maintenance','public.'||tbl,'UPDATE')
  OR has_table_privilege('mkm_maintenance','public.'||tbl,'DELETE')
  THEN RAISE EXCEPTION 'maintenance role has unexpected table privileges'; END IF;
 END LOOP;
 IF has_schema_privilege('mkm_maintenance','public','CREATE')
 OR has_function_privilege('mkm_maintenance','public.mkm_renewal_sign_jobs()','EXECUTE')
 OR has_function_privilege('mkm_maintenance','public.mkm_renewal_confirm(bigint,bigint,text,text,timestamptz)','EXECUTE')
 OR has_function_privilege('mkm_certificate_manager','public.mkm_maintenance_target(bigint)','EXECUTE')
 OR has_function_privilege('mkm_certificate_renewal','public.mkm_maintenance_target(bigint)','EXECUTE')
 OR has_function_privilege('mkm_certificate_verifier','public.mkm_maintenance_target(bigint)','EXECUTE')
 THEN RAISE EXCEPTION 'maintenance role has unexpected function privileges'; END IF;
END $$;
COMMIT;
