BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='047_notification_rate_limits.sql')
 THEN RAISE EXCEPTION 'Migration 047 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database
 WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;

-- Keep terminal delivery metadata for 90 days and digest identities for
-- 90 days; remove bulky terminal snapshots after 30 days. Active jobs
-- still require their complete payload. No change to monitor history.
ALTER TABLE public.notification_digest_runs DROP CONSTRAINT digest_run_snapshot;
ALTER TABLE public.notification_digest_runs ADD CONSTRAINT digest_run_snapshot CHECK(
 (snapshot IS NULL OR (jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=2000000))
 AND (status NOT IN ('queued','leased') OR (snapshot IS NOT NULL AND next_attempt_at IS NOT NULL))
 AND (status NOT IN ('delivered','dead') OR next_attempt_at IS NOT NULL)
);
CREATE INDEX idx_notify_terminal_retention ON public.notification_outbox(updated_at,id)
 WHERE status IN ('delivered','dead','cancelled','expired');
CREATE INDEX idx_notify_digest_retention ON public.notification_digest_runs(updated_at,id)
 WHERE status NOT IN ('pending','queued','leased');
CREATE INDEX idx_notify_transition_retention ON public.notification_transition_inbox(processed_at,id)
 WHERE status IN ('processed','expired');
CREATE INDEX idx_notify_transition_stale ON public.notification_transition_inbox(captured_at,id)
 WHERE status='pending';
CREATE INDEX idx_notify_receipt_retention ON public.telegram_update_receipts(processed_at,bot_id,update_id);
CREATE INDEX idx_notify_recurrence_retention ON public.notification_email_recurrence_markers(last_enqueued_at);
CREATE INDEX idx_notify_proof_retention ON public.notification_recipient_proofs(consumed_at)
 WHERE consumed_at IS NOT NULL;

-- One fixed, bounded maintenance stage per statement/transaction.
-- Owner functions are allowlisted; no caller-controlled SQL, clock or age.
-- No direct DELETE privileges and no access to credential bytes.
CREATE FUNCTION public.mkm_notification_maintenance(p_stage text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE n integer; at_time timestamptz:=statement_timestamp();
BEGIN
 IF p_stage IS NULL OR p_stage NOT IN ('expire-inbox','buckets','receipts','proofs','recurrence','ledger','snapshots','outbox','digests','inbox')
 THEN RAISE EXCEPTION 'Invalid maintenance stage'; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('mkm:notification:retention:v1',0))
 THEN RETURN 0; END IF;
 CASE p_stage
 WHEN 'expire-inbox' THEN
  WITH selected AS (
   SELECT id FROM public.notification_transition_inbox
   WHERE status='pending' AND captured_at<at_time-interval '10 minutes'
   ORDER BY captured_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_transition_inbox x SET status='expired',processed_at=at_time
   FROM selected s WHERE x.id=s.id;
 WHEN 'buckets' THEN
  WITH selected AS (
   SELECT bucket_key FROM public.notification_rate_buckets WHERE expires_at<at_time
   ORDER BY expires_at,bucket_key LIMIT 100 FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.notification_rate_buckets x USING selected s WHERE x.bucket_key=s.bucket_key;
 WHEN 'receipts' THEN
  WITH selected AS (
   SELECT bot_id,update_id FROM public.telegram_update_receipts
   WHERE processed_at<at_time-interval '30 days'
   ORDER BY processed_at,bot_id,update_id LIMIT 100 FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.telegram_update_receipts x USING selected s
   WHERE x.bot_id=s.bot_id AND x.update_id=s.update_id;
 WHEN 'proofs' THEN
  -- Pending expired proofs are needed for renewal. Never delete them.
  WITH selected AS (
   SELECT p.recipient_id FROM public.notification_recipient_proofs p
   JOIN public.notification_recipients r ON r.id=p.recipient_id
   WHERE p.consumed_at<at_time-interval '30 days' AND r.status IN ('verified','revoked')
   ORDER BY p.consumed_at,p.recipient_id LIMIT 100 FOR UPDATE OF p SKIP LOCKED
  )
  DELETE FROM public.notification_recipient_proofs x USING selected s WHERE x.recipient_id=s.recipient_id;
 WHEN 'recurrence' THEN
  WITH selected AS (
   SELECT recipient_id,equipment_id,interface_id FROM public.notification_email_recurrence_markers
   WHERE last_enqueued_at<at_time-interval '30 days'
   ORDER BY last_enqueued_at,recipient_id,equipment_id,interface_id LIMIT 100 FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.notification_email_recurrence_markers x USING selected s
   WHERE (x.recipient_id,x.equipment_id,x.interface_id)=(s.recipient_id,s.equipment_id,s.interface_id);
 WHEN 'ledger' THEN
  -- Preserve open incidents and all windows that could still materialize.
  -- Lock preference rows first, consistent with materialization's locks;
  -- skip absent preferences, disabled recipients normally clear on revoke.
  WITH candidates AS (
   SELECT p.recipient_id,p.window_start_at,p.digest_enabled
   FROM public.notification_email_preferences p
   WHERE EXISTS(SELECT 1 FROM public.notification_email_digest_events x
    JOIN public.monitoring_events e ON e.id=x.event_id
    WHERE x.recipient_id=p.recipient_id AND e.resolved_at<at_time-interval '7 days'
     AND (NOT p.digest_enabled OR e.resolved_at<p.window_start_at)
     AND NOT EXISTS(SELECT 1 FROM public.notification_digest_runs d
      WHERE d.recipient_id=p.recipient_id AND d.status='pending'
      AND d.window_start<=e.resolved_at))
   ORDER BY p.recipient_id LIMIT 10 FOR UPDATE OF p SKIP LOCKED
  ), selected AS (
   SELECT x.recipient_id,x.event_id FROM candidates p
   JOIN public.notification_email_digest_events x ON x.recipient_id=p.recipient_id
   JOIN public.monitoring_events e ON e.id=x.event_id
   WHERE e.resolved_at<at_time-interval '7 days'
    AND (NOT p.digest_enabled OR e.resolved_at<p.window_start_at)
    AND NOT EXISTS(SELECT 1 FROM public.notification_digest_runs d
     WHERE d.recipient_id=p.recipient_id AND d.status='pending' AND d.window_start<=e.resolved_at)
   ORDER BY e.resolved_at,x.recipient_id,x.event_id LIMIT 100 FOR UPDATE OF x SKIP LOCKED
  )
  DELETE FROM public.notification_email_digest_events x USING selected s
   WHERE (x.recipient_id,x.event_id)=(s.recipient_id,s.event_id);
 WHEN 'snapshots' THEN
  WITH selected AS (
   SELECT id FROM public.notification_digest_runs
   WHERE status NOT IN ('pending','queued','leased') AND snapshot IS NOT NULL
    AND updated_at<at_time-interval '30 days'
   ORDER BY updated_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_digest_runs x SET snapshot=NULL FROM selected s WHERE x.id=s.id;
 WHEN 'outbox' THEN
  -- Preserve opening receipt while incident is unresolved, and while
  -- a recovery may still be published/delivered. Cooldown is only 30min.
  WITH selected AS (
   SELECT o.id FROM public.notification_outbox o JOIN public.monitoring_events e ON e.id=o.event_id
   WHERE o.status IN ('delivered','dead','cancelled','expired')
    AND o.updated_at<at_time-interval '90 days'
    AND e.resolved_at<at_time-interval '90 days'
    AND NOT EXISTS(SELECT 1 FROM public.notification_outbox a WHERE a.event_id=o.event_id AND a.status IN ('queued','leased'))
    AND NOT EXISTS(SELECT 1 FROM public.notification_transition_inbox t WHERE t.event_id=o.event_id AND t.status='pending')
   ORDER BY o.updated_at,o.id LIMIT 100 FOR UPDATE OF o SKIP LOCKED
  )
  DELETE FROM public.notification_outbox x USING selected s WHERE x.id=s.id;
 WHEN 'digests' THEN
  WITH selected AS (
   SELECT d.id FROM public.notification_digest_runs d
   WHERE d.status NOT IN ('pending','queued','leased')
    AND d.updated_at<at_time-interval '90 days' AND d.window_end<at_time-interval '90 days'
    AND EXISTS(SELECT 1 FROM public.notification_email_preferences p WHERE p.recipient_id=d.recipient_id
     AND (NOT p.digest_enabled OR p.window_start_at>=d.window_end))
   ORDER BY d.updated_at,d.id LIMIT 100 FOR UPDATE OF d SKIP LOCKED
  )
  DELETE FROM public.notification_digest_runs x USING selected s WHERE x.id=s.id;
 WHEN 'inbox' THEN
  WITH selected AS (
   SELECT t.id FROM public.notification_transition_inbox t
   JOIN public.monitoring_events e ON e.id=t.event_id
   WHERE t.status IN ('processed','expired') AND t.processed_at<at_time-interval '90 days'
    AND e.resolved_at<at_time-interval '90 days'
   ORDER BY t.processed_at,t.id LIMIT 100 FOR UPDATE OF t SKIP LOCKED
  )
  DELETE FROM public.notification_transition_inbox x USING selected s WHERE x.id=s.id;
 END CASE;
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n;
END
$fn$;
REVOKE ALL ON FUNCTION public.mkm_notification_maintenance(text) FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('048_notification_retention.sql');
COMMIT;
