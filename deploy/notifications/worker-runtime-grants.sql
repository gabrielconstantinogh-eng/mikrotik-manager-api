BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) OR NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='052_notification_runtime_wiring.sql') THEN RAISE EXCEPTION 'Runtime grants prerequisite missing'; END IF;
END $guard$;
GRANT EXECUTE ON FUNCTION public.mkm_notify_lock_preferences(bigint),public.mkm_notify_record_digest_event(bigint,text,bigint),public.mkm_notify_next_transition(),public.mkm_notify_finish_transition(bigint,text) TO mkm_notify_publish;
GRANT SELECT(id,event_id,event_action,channel,recipient_ref,recipient_id,status,created_at) ON public.notification_outbox TO mkm_notify_publish;
CREATE POLICY notify_publisher_read ON public.notification_outbox FOR SELECT TO mkm_notify_publish USING(true);
GRANT SELECT(id,equipment_id,event_type,severity) ON public.monitoring_events TO mkm_notify_publish;
GRANT EXECUTE ON FUNCTION public.mkm_notify_schedule_due(bigint),public.mkm_notify_lock_preferences(bigint),public.mkm_notify_email_authorized(bigint,bigint) TO mkm_notify_digest;
GRANT SELECT(next_due_at) ON public.notification_email_preferences TO mkm_notify_digest;
GRANT UPDATE(last_error_code) ON public.notification_outbox,public.notification_digest_runs TO mkm_notify_maintenance;
COMMIT;
