BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 OR NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='048_notification_retention.sql')
 THEN RAISE EXCEPTION 'Retention ACL prerequisite missing'; END IF;
END $guard$;
GRANT EXECUTE ON FUNCTION public.mkm_notification_maintenance(text) TO mkm_notify_maintenance;
COMMIT;
