BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) OR NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='059_notification_enrollment_contracts.sql') THEN RAISE EXCEPTION 'Enrollment prerequisite missing'; END IF;
END $guard$;
CREATE ROLE mkm_notify_enroll NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT CONNECT ON DATABASE mikrotik_manager TO mkm_notify_enroll;
GRANT USAGE ON SCHEMA public TO mkm_notify_enroll;
GRANT EXECUTE ON FUNCTION public.mkm_notify_enrollment_prepare(bigint,bigint,text,text,bytea,bytea,bytea,text,bigint),public.mkm_notify_enrollment_destination(bigint,bigint,bigint,text),public.mkm_notify_pause_email(integer),public.mkm_notify_pause_telegram(integer) TO mkm_notify_enroll;
COMMIT;
