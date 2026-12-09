BEGIN;
GRANT EXECUTE ON FUNCTION public.mkm_bootstrap_csr(BIGINT,INET,BYTEA,TEXT,TEXT,TEXT) TO mkm_bootstrap_proof;
GRANT EXECUTE ON FUNCTION public.mkm_bootstrap_sign_jobs() TO mkm_certificate_manager;
GRANT EXECUTE ON FUNCTION public.mkm_bootstrap_sign_result(BIGINT,BIGINT,BOOLEAN) TO mkm_certificate_manager;
DO $$ BEGIN
    IF has_any_column_privilege('mkm_bootstrap_proof','public.provisioning_bootstrap_credentials','SELECT')
        OR has_any_column_privilege('mkm_certificate_manager','public.provisioning_bootstrap_credentials','SELECT')
        OR has_any_column_privilege('mkm_bootstrap_proof','public.provisioning_bootstrap_csrs','SELECT')
        OR has_any_column_privilege('mkm_certificate_manager','public.provisioning_bootstrap_csrs','UPDATE')
    THEN RAISE EXCEPTION 'Privilégios PUBLIC incompatíveis com entrega TLS'; END IF;
END $$;
COMMIT;
