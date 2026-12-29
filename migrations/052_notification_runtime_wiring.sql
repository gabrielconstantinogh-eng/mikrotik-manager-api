BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='051_notification_equipment_lifecycle.sql') THEN RAISE EXCEPTION 'Migration 051 required'; END IF;
 IF current_database()='mikrotik_manager' AND (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner'))) THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
CREATE FUNCTION public.mkm_notify_lock_preferences(p_recipient bigint)
RETURNS TABLE(urgent_enabled boolean,digest_enabled boolean,send_empty boolean,local_time text,timezone text,window_start_at timestamptz,next_due_at timestamptz,next_due_exact text,window_start_exact text,next_local_date text,now_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT p.urgent_enabled,p.digest_enabled,p.send_empty,p.local_time::text,p.timezone,p.window_start_at,p.next_due_at,p.next_due_at::text,p.window_start_at::text,p.next_local_date::text,statement_timestamp()
 FROM public.notification_email_preferences p WHERE p.recipient_id=p_recipient FOR UPDATE
$fn$;
CREATE FUNCTION public.mkm_notify_record_digest_event(p_event bigint,p_action text,p_recipient bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE t record;
BEGIN
 SELECT * INTO t FROM public.notification_transition_inbox WHERE event_id=p_event AND event_action=p_action AND status='pending' AND effective_at BETWEEN statement_timestamp()-interval '5 minutes' AND statement_timestamp() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT public.mkm_notify_lock_recipient(p_recipient,'email',false) THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.mkm_notify_scope_recipients(t.equipment_id,t.captured_at,101) r WHERE r.id=p_recipient::text AND r.channel='email') THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.notification_email_preferences WHERE recipient_id=p_recipient AND digest_enabled FOR SHARE) THEN RETURN false; END IF;
 INSERT INTO public.notification_email_digest_events(recipient_id,event_id) VALUES(p_recipient,p_event) ON CONFLICT DO NOTHING;
 RETURN true;
END
$fn$;
CREATE FUNCTION public.mkm_notify_next_transition()
RETURNS TABLE(id text,event_id text,equipment_id text,interface_id text,event_action text,event_type text,path_verified boolean,route_scope_verified boolean,captured_at timestamptz,stale boolean,future boolean)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT t.id::text,t.event_id::text,t.equipment_id::text,t.interface_id::text,t.event_action,t.event_type,t.path_verified,t.route_scope_verified,t.captured_at,t.effective_at<statement_timestamp()-interval '5 minutes',t.effective_at>statement_timestamp()
 FROM public.notification_transition_inbox t WHERE t.status='pending' ORDER BY t.id LIMIT 1 FOR UPDATE SKIP LOCKED
$fn$;
CREATE FUNCTION public.mkm_notify_finish_transition(p_id bigint,p_status text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 IF p_status IS NULL OR p_status NOT IN ('processed','expired') THEN RAISE EXCEPTION 'Invalid transition completion'; END IF;
 UPDATE public.notification_transition_inbox SET status=p_status,processed_at=statement_timestamp()
 WHERE id=p_id AND status='pending' AND (p_status='processed' OR effective_at<statement_timestamp()-interval '5 minutes');
 RETURN FOUND;
END
$fn$;
-- Scheduler controls cursor through one atomic operation; never grants
-- arbitrary preference mutation. Snapshot materialization remains blocked
-- on incomplete coverage; no fabricated historyComplete.
CREATE FUNCTION public.mkm_notify_schedule_due(p_recipient bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE p record; n record; st text; inserted integer;
BEGIN
 IF NOT public.mkm_notify_digest_lock(p_recipient) THEN RETURN 'unavailable'; END IF;
 SELECT * INTO p FROM public.notification_email_preferences WHERE recipient_id=p_recipient FOR UPDATE;
 IF NOT FOUND OR NOT p.digest_enabled THEN RETURN 'unavailable'; END IF;
 IF p.next_due_at>statement_timestamp() THEN RETURN 'not_due'; END IF;
 SELECT * INTO n FROM public.mkm_next_digest_boundary(p.next_due_at,p.timezone,p.local_time);
 IF NOT FOUND OR n.due_at<=p.next_due_at OR n.due_at-p.next_due_at>interval '26 hours' THEN RAISE EXCEPTION 'Invalid digest boundary'; END IF;
 st:=CASE WHEN statement_timestamp()-p.next_due_at>interval '48 hours' THEN 'skipped_expired' ELSE 'pending' END;
 INSERT INTO public.notification_digest_runs(recipient_id,local_date,timezone,local_time,window_start,window_end,send_empty,status)
 VALUES(p_recipient,p.next_local_date,p.timezone,p.local_time,p.window_start_at,p.next_due_at,p.send_empty,st) ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 UPDATE public.notification_email_preferences SET window_start_at=p.next_due_at,next_due_at=n.due_at,next_local_date=n.local_date,updated_at=statement_timestamp() WHERE recipient_id=p_recipient;
 RETURN CASE WHEN inserted=1 THEN st ELSE 'duplicate' END;
END
$fn$;
CREATE OR REPLACE FUNCTION public.mkm_notify_scope_equipment(p_recipient bigint)
RETURNS TABLE(equipment_id text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT a.equipment_id::text FROM public.notification_equipment_scope a JOIN public.notification_recipients r ON r.id=a.recipient_id AND r.channel='email'
 WHERE a.recipient_id=p_recipient AND public.mkm_notify_scope_authorized(p_recipient,a.equipment_id) ORDER BY a.equipment_id LIMIT 10001
$fn$;
REVOKE ALL ON FUNCTION public.mkm_notify_lock_preferences(bigint),public.mkm_notify_record_digest_event(bigint,text,bigint),public.mkm_notify_next_transition(),public.mkm_notify_finish_transition(bigint,text),public.mkm_notify_schedule_due(bigint) FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('052_notification_runtime_wiring.sql');
COMMIT;
