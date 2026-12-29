BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='055_notification_digest_state_gaps.sql') THEN RAISE EXCEPTION 'Migration 055 required'; END IF;
 IF current_database()='mikrotik_manager' AND (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner'))) THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;

-- Serialize scope removal with publisher and digest recipient locks.
-- No scope-row locking by publisher: after acquiring recipient lock it
-- rechecks the committed scope in the intent/ledger contract.
CREATE FUNCTION public.mkm_notify_scope_change_lock()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 IF TG_OP='DELETE' THEN
  PERFORM 1 FROM public.notification_recipients WHERE id=OLD.recipient_id FOR UPDATE;
  RETURN OLD;
 END IF;
 PERFORM 1 FROM public.notification_recipients WHERE id=NEW.recipient_id FOR UPDATE;
 NEW.granted_at:=clock_timestamp();
 RETURN NEW;
END
$fn$;
CREATE TRIGGER mkm_notify_scope_change_lock BEFORE INSERT OR DELETE ON public.notification_equipment_scope
 FOR EACH ROW EXECUTE FUNCTION public.mkm_notify_scope_change_lock();

-- A complete eligible recorded-event window is NOT continuous monitoring.
-- No positive claim for empty history: an empty eligible ledger cannot
-- establish observation continuity. Keep empty/incomplete reports blocked.
-- Only currently authorized scope, no historical recipient enumeration.
CREATE FUNCTION public.mkm_notify_digest_recorded_scope(p_recipient bigint,p_from timestamptz,p_to timestamptz)
RETURNS TABLE(equipment_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT a.equipment_id::text FROM public.notification_equipment_scope a
 WHERE a.recipient_id=p_recipient
 AND public.mkm_notify_digest_history_guard(p_recipient,p_from,p_to)='candidate_only'
 AND EXISTS(SELECT 1 FROM public.notification_email_digest_events l JOIN public.monitoring_events e ON e.id=l.event_id
 WHERE l.recipient_id=p_recipient AND l.first_seen_at<=p_to AND e.started_at<p_to AND (e.resolved_at IS NULL OR e.resolved_at>=p_from))
 ORDER BY a.equipment_id LIMIT 10001
$fn$;

-- Fixed read projection, only pending report for the specified recipient.
-- Locks live until transaction commits. No access to raw details or PII.
CREATE FUNCTION public.mkm_notify_digest_pending(p_run bigint,p_recipient bigint)
RETURNS TABLE(id text,window_start timestamptz,window_end timestamptz,send_empty boolean,now_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT d.id::text,d.window_start,d.window_end,d.send_empty,statement_timestamp()
 FROM public.notification_digest_runs d WHERE d.id=p_run AND d.recipient_id=p_recipient AND d.status='pending' FOR UPDATE
$fn$;
CREATE FUNCTION public.mkm_notify_digest_projection(p_run bigint,p_recipient bigint)
RETURNS TABLE("eventId" text,"equipmentId" text,"interfaceId" text,"eventType" text,severity text,"startedAt" timestamptz,"resolvedAt" timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT e.id::text,e.equipment_id::text,e.interface_id::text,e.event_type::text,e.severity::text,e.started_at,e.resolved_at
 FROM public.notification_digest_runs d JOIN public.notification_email_digest_events x ON x.recipient_id=d.recipient_id
 JOIN public.monitoring_events e ON e.id=x.event_id
 WHERE d.id=p_run AND d.recipient_id=p_recipient AND d.status='pending'
 AND e.equipment_id::text IN (SELECT equipment_id FROM public.mkm_notify_digest_recorded_scope(p_recipient,d.window_start,d.window_end))
 AND x.first_seen_at<=d.window_end AND e.started_at<d.window_end AND (e.resolved_at IS NULL OR e.resolved_at>=d.window_start)
 ORDER BY e.id LIMIT 50001
$fn$;
CREATE FUNCTION public.mkm_notify_digest_finalize(p_run bigint,p_recipient bigint,p_status text,p_snapshot jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE d record;
BEGIN
 IF NOT public.mkm_notify_digest_lock(p_recipient) THEN RETURN false; END IF;
 SELECT * INTO d FROM public.notification_digest_runs WHERE id=p_run AND recipient_id=p_recipient AND status='pending' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF p_status='skipped_expired' AND p_snapshot IS NULL AND d.window_end<statement_timestamp()-interval '48 hours' THEN
  UPDATE public.notification_digest_runs SET status=p_status,updated_at=statement_timestamp() WHERE id=p_run;
  RETURN true;
 END IF;
 IF p_status IS DISTINCT FROM 'queued' OR p_snapshot IS NULL OR jsonb_typeof(p_snapshot) IS DISTINCT FROM 'object'
 OR jsonb_typeof(p_snapshot->'groups') IS DISTINCT FROM 'array' OR octet_length(p_snapshot::text)>1900000
 OR d.window_end<statement_timestamp()-interval '48 hours'
 OR NOT EXISTS(SELECT 1 FROM public.mkm_notify_digest_recorded_scope(p_recipient,d.window_start,d.window_end))
 THEN RETURN false; END IF;
 IF jsonb_array_length(p_snapshot->'groups')=0 OR EXISTS(
 SELECT 1 FROM jsonb_array_elements(p_snapshot->'groups') g
 WHERE NOT EXISTS(SELECT 1 FROM public.mkm_notify_digest_recorded_scope(p_recipient,d.window_start,d.window_end) a WHERE a.equipment_id=g->>'equipmentId'))
 THEN RETURN false; END IF;
 UPDATE public.notification_digest_runs SET status='queued',snapshot=p_snapshot,next_attempt_at=statement_timestamp(),updated_at=statement_timestamp() WHERE id=p_run;
 RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION public.mkm_notify_scope_change_lock(),public.mkm_notify_digest_recorded_scope(bigint,timestamptz,timestamptz),public.mkm_notify_digest_pending(bigint,bigint),public.mkm_notify_digest_projection(bigint,bigint),public.mkm_notify_digest_finalize(bigint,bigint,text,jsonb) FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('056_notification_digest_materialization.sql');
COMMIT;
