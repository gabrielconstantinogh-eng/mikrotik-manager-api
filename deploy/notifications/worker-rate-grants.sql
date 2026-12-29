-- DBA rehearsal after 047 and worker-roles.sql; no login activation.
BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 OR NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='047_notification_rate_limits.sql')
 THEN RAISE EXCEPTION 'Rate ACL prerequisite missing'; END IF;
END $guard$;
GRANT EXECUTE ON FUNCTION public.mkm_notify_rate_telegram(text),public.mkm_notify_pause_telegram(integer) TO mkm_notify_telegram;
GRANT EXECUTE ON FUNCTION public.mkm_notify_rate_email(text),public.mkm_notify_pause_email(integer) TO mkm_notify_email;
GRANT EXECUTE ON FUNCTION public.mkm_notify_rate_digest(text),public.mkm_notify_pause_email(integer) TO mkm_notify_digest;
COMMIT;
