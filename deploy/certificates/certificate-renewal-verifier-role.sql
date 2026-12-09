-- DBA in intended database only. No login or automatic membership grant.
BEGIN;
CREATE ROLE mkm_certificate_verifier NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO mkm_certificate_verifier;
GRANT EXECUTE ON FUNCTION public.mkm_renewal_verify_candidate(BIGINT,BIGINT),public.mkm_renewal_confirm(BIGINT,BIGINT,TEXT,TEXT,TIMESTAMPTZ) TO mkm_certificate_verifier;
DO $$ BEGIN
 IF has_any_column_privilege('mkm_certificate_verifier','public.monitoring_settings','SELECT')
 OR has_any_column_privilege('mkm_certificate_verifier','public.provisioning_certificates','UPDATE')
 OR has_any_column_privilege('mkm_certificate_verifier','public.provisioning_renewal_credentials','SELECT')
 OR has_table_privilege('mkm_certificate_verifier','public.mkm_renewal_verification_candidate','SELECT')
 OR has_function_privilege('mkm_certificate_manager','public.mkm_renewal_confirm(bigint,bigint,text,text,timestamptz)','EXECUTE')
 OR has_function_privilege('mkm_certificate_renewal','public.mkm_renewal_verify_candidate(bigint,bigint)','EXECUTE')
 OR has_function_privilege('mkm_certificate_renewal','public.mkm_renewal_confirm(bigint,bigint,text,text,timestamptz)','EXECUTE')
 OR has_schema_privilege('mkm_certificate_verifier','public','CREATE')
 THEN RAISE EXCEPTION 'Privilégios incompatíveis com verificador'; END IF;
END $$;
COMMIT;
