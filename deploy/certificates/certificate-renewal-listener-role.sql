-- DBA only, in intended DB after 017. Separate future listener identity.
BEGIN;
CREATE ROLE mkm_certificate_renewal LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
    NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO mkm_certificate_renewal;
GRANT EXECUTE ON FUNCTION public.mkm_renewal_request(BIGINT,INET,BYTEA,BIGINT,TEXT,TEXT) TO mkm_certificate_renewal;
DO $$ DECLARE tbl TEXT; BEGIN
    FOREACH tbl IN ARRAY ARRAY['provisioning_renewal_credentials','provisioning_renewal_csrs',
      'provisioning_certificate_renewals','provisioning_certificates','provisioning_bootstrap_sessions',
      'provisioning_bootstrap_credentials','equipments','monitoring_settings','users'] LOOP
        IF has_any_column_privilege('mkm_certificate_renewal','public.'||tbl,'SELECT')
          OR has_any_column_privilege('mkm_certificate_renewal','public.'||tbl,'INSERT')
          OR has_any_column_privilege('mkm_certificate_renewal','public.'||tbl,'UPDATE')
          OR has_table_privilege('mkm_certificate_renewal','public.'||tbl,'DELETE')
        THEN RAISE EXCEPTION 'Privilégios incompatíveis com listener de renovação'; END IF;
    END LOOP;
    IF has_schema_privilege('mkm_certificate_renewal','public','CREATE')
      OR has_function_privilege('mkm_certificate_renewal','public.mkm_renewal_plan(bigint)','EXECUTE')
    THEN RAISE EXCEPTION 'Privilégios incompatíveis com listener de renovação'; END IF;
END $$;
COMMIT;
