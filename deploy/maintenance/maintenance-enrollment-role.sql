BEGIN;
CREATE ROLE mkm_enrollment_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO mkm_enrollment_worker;
GRANT EXECUTE ON FUNCTION public.mkm_enrollment_next(),public.mkm_enrollment_target(bigint),public.mkm_enrollment_publish(bigint,text),public.mkm_enrollment_finish(bigint,text,text,text,timestamptz),public.mkm_enrollment_retry(bigint) TO mkm_enrollment_worker;
GRANT EXECUTE ON FUNCTION public.mkm_enrollment_public(bigint,inet,bytea) TO mkm_bootstrap_proof;
COMMIT;
