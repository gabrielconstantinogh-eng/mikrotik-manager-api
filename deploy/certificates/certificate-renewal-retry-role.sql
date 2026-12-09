BEGIN;
GRANT EXECUTE ON FUNCTION public.mkm_renewal_failure(BIGINT,BIGINT,TEXT,TEXT) TO mkm_certificate_manager;
DO $$ BEGIN
 IF has_function_privilege('mkm_certificate_renewal','public.mkm_renewal_failure(bigint,bigint,text,text)','EXECUTE')
 OR has_any_column_privilege('mkm_certificate_manager','public.provisioning_renewal_csrs','UPDATE')
 OR has_any_column_privilege('mkm_certificate_renewal','public.provisioning_renewal_csrs','SELECT')
 THEN RAISE EXCEPTION 'Privilégios incompatíveis com reintentos'; END IF;
END $$;
COMMIT;
