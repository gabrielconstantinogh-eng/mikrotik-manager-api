BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) OR NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='060_notification_telegram_start.sql') THEN RAISE EXCEPTION 'Start ACL prerequisite missing'; END IF;
END $guard$;
GRANT EXECUTE ON FUNCTION public.mkm_notify_rate_telegram_start(text),public.mkm_notify_pause_telegram(integer) TO mkm_notify_poll;
COMMIT;
