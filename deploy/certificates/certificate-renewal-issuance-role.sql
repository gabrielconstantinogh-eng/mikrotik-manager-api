BEGIN;
GRANT EXECUTE ON FUNCTION public.mkm_renewal_sign_jobs() TO mkm_certificate_manager;
GRANT EXECUTE ON FUNCTION public.mkm_renewal_store(BIGINT,BIGINT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TIMESTAMPTZ,TIMESTAMPTZ) TO mkm_certificate_manager;
GRANT EXECUTE ON FUNCTION public.mkm_renewal_poll(BIGINT,INET,BYTEA,BIGINT) TO mkm_certificate_renewal;
DO $$ BEGIN
 IF has_function_privilege('mkm_certificate_renewal','public.mkm_renewal_sign_jobs()','EXECUTE')
 OR has_function_privilege('mkm_certificate_renewal','public.mkm_renewal_store(bigint,bigint,text,text,text,text,text,text,timestamptz,timestamptz)','EXECUTE')
 OR has_function_privilege('mkm_certificate_manager','public.mkm_renewal_poll(bigint,inet,bytea,bigint)','EXECUTE')
 OR has_any_column_privilege('mkm_certificate_manager','public.provisioning_renewal_credentials','SELECT')
 OR has_any_column_privilege('mkm_certificate_renewal','public.provisioning_certificate_renewals','SELECT')
 THEN RAISE EXCEPTION 'Privilégios incompatíveis com emissão/entrega'; END IF;
END $$;
COMMIT;
