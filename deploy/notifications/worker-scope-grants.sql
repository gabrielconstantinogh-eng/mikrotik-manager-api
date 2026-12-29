BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 OR NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='049_notification_equipment_scope.sql')
 THEN RAISE EXCEPTION 'Scope ACL prerequisite missing'; END IF;
END $guard$;
GRANT EXECUTE ON FUNCTION public.mkm_notify_scope_authorized(bigint,bigint) TO mkm_notify_publish,mkm_notify_email,mkm_notify_telegram;
GRANT EXECUTE ON FUNCTION public.mkm_notify_scope_recipients(bigint,timestamptz,integer) TO mkm_notify_publish;
GRANT EXECUTE ON FUNCTION public.mkm_notify_scope_equipment(bigint) TO mkm_notify_digest;
COMMIT;
