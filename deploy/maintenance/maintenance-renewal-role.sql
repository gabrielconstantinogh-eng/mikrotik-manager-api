BEGIN;
GRANT EXECUTE ON FUNCTION public.mkm_maintenance_renewal(BIGINT,BIGINT,TEXT,TEXT) TO mkm_maintenance;
DO $$ BEGIN
 IF has_function_privilege('mkm_maintenance','public.mkm_renewal_store(bigint,bigint,text,text,text,text,text,text,timestamptz,timestamptz)','EXECUTE')
 OR has_function_privilege('mkm_maintenance','public.mkm_renewal_confirm(bigint,bigint,text,text,timestamptz)','EXECUTE')
 OR has_function_privilege('mkm_maintenance','public.mkm_renewal_lock_authority(bigint,text)','EXECUTE')
 OR has_function_privilege('mkm_certificate_manager','public.mkm_maintenance_renewal(bigint,bigint,text,text)','EXECUTE')
 OR has_function_privilege('mkm_certificate_renewal','public.mkm_maintenance_renewal(bigint,bigint,text,text)','EXECUTE')
 OR has_function_privilege('mkm_certificate_verifier','public.mkm_maintenance_renewal(bigint,bigint,text,text)','EXECUTE')
 OR has_any_column_privilege('mkm_maintenance','public.provisioning_renewal_credentials','SELECT')
 THEN RAISE EXCEPTION 'maintenance renewal privileges invalid'; END IF;
END $$;
COMMIT;
