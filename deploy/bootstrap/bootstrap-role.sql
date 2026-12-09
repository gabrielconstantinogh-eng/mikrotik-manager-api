BEGIN;
CREATE ROLE mkm_bootstrap_proof LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO mkm_bootstrap_proof;
GRANT EXECUTE ON FUNCTION public.mkm_bootstrap_prove(BIGINT,INET,BYTEA) TO mkm_bootstrap_proof;
GRANT EXECUTE ON FUNCTION public.mkm_bootstrap_expire() TO mkm_wireguard_agent;
DO $$ BEGIN
    IF has_schema_privilege('mkm_bootstrap_proof','public','CREATE')
        OR has_any_column_privilege('mkm_bootstrap_proof','public.provisioning_bootstrap_sessions','SELECT')
        OR has_any_column_privilege('mkm_bootstrap_proof','public.provisioning_reservations','SELECT')
        OR has_any_column_privilege('mkm_bootstrap_proof','public.equipments','SELECT')
        OR has_any_column_privilege('mkm_bootstrap_proof','public.users','SELECT')
        OR has_any_column_privilege('mkm_bootstrap_proof','public.monitoring_settings','SELECT')
    THEN RAISE EXCEPTION 'Privilégios PUBLIC incompatíveis com bootstrap'; END IF;
END $$;
COMMIT;
