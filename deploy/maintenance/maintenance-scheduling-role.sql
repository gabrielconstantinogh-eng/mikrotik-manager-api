BEGIN;
GRANT EXECUTE ON FUNCTION public.mkm_renewal_verification_jobs(BIGINT) TO mkm_certificate_verifier;
GRANT EXECUTE ON FUNCTION public.mkm_maintenance_confirmed(BIGINT,BIGINT) TO mkm_maintenance;
DO $$ BEGIN
 IF has_function_privilege('mkm_maintenance','public.mkm_renewal_verification_jobs(bigint)','EXECUTE')
 OR has_function_privilege('mkm_certificate_verifier','public.mkm_maintenance_confirmed(bigint,bigint)','EXECUTE')
 OR has_function_privilege('mkm_certificate_manager','public.mkm_renewal_verification_jobs(bigint)','EXECUTE')
 OR has_function_privilege('mkm_certificate_manager','public.mkm_maintenance_confirmed(bigint,bigint)','EXECUTE')
 OR has_function_privilege('mkm_certificate_renewal','public.mkm_renewal_verification_jobs(bigint)','EXECUTE')
 OR has_function_privilege('mkm_certificate_renewal','public.mkm_maintenance_confirmed(bigint,bigint)','EXECUTE')
 THEN RAISE EXCEPTION 'scheduling privileges invalid'; END IF;
END $$;
COMMIT;
