BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) OR NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='056_notification_digest_materialization.sql') THEN RAISE EXCEPTION 'Materialization prerequisite missing'; END IF;
END $guard$;
GRANT EXECUTE ON FUNCTION public.mkm_notify_digest_recorded_scope(bigint,timestamptz,timestamptz),public.mkm_notify_digest_pending(bigint,bigint),public.mkm_notify_digest_projection(bigint,bigint),public.mkm_notify_digest_finalize(bigint,bigint,text,jsonb) TO mkm_notify_digest;
-- Publisher cooldown joins read only these fixed projections.
GRANT SELECT(id,equipment_id,event_type,severity) ON public.monitoring_events TO mkm_notify_publish;
COMMIT;
