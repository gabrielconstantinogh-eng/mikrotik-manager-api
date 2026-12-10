BEGIN;
CREATE ROLE mkm_decommission_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO mkm_decommission_worker;
GRANT EXECUTE ON FUNCTION public.mkm_decommission_next(),public.mkm_decommission_step(bigint,timestamptz) TO mkm_decommission_worker;
COMMIT;
