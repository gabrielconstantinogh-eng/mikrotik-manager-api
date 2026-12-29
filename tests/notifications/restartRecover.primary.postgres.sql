-- Fresh session; exercise claim/ACK fencing under the actual channel role.
BEGIN;
DO $test$
BEGIN
 IF (SELECT count(*) FROM public.notification_transition_inbox WHERE status='pending')<>1
 THEN RAISE EXCEPTION 'Committed inbox lost'; END IF;
END $test$;
SET LOCAL ROLE mkm_notify_telegram;
DO $test$
DECLARE job bigint; n integer;
 old_token uuid:='10000000-0000-4000-8000-000000000001';
 new_token uuid:='20000000-0000-4000-8000-000000000002';
BEGIN
 WITH candidate AS (
  SELECT o.id FROM public.notification_outbox o
  JOIN public.notification_recipients r ON r.id=o.recipient_id AND r.channel=o.channel
    AND r.status='verified' AND r.enabled
  JOIN public.users u ON u.id=r.user_id AND u.is_active
  WHERE o.channel='telegram' AND o.expires_at>statement_timestamp() AND o.attempt_count<12
   AND o.status='leased' AND o.lease_until<=statement_timestamp()
  ORDER BY o.next_attempt_at,o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED
 )
 UPDATE public.notification_outbox o SET status='leased',attempt_count=o.attempt_count+1,
 lease_token=new_token,lease_until=statement_timestamp()+interval '60 seconds',updated_at=statement_timestamp()
 FROM candidate c WHERE o.id=c.id RETURNING o.id INTO job;
 IF job IS NULL THEN RAISE EXCEPTION 'Reclaim failed'; END IF;
 UPDATE public.notification_outbox SET status='delivered',delivered_at=statement_timestamp(),
 lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
 WHERE id=job AND lease_token=old_token AND status='leased';
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>0 THEN RAISE EXCEPTION 'Stale ACK accepted'; END IF;
 UPDATE public.notification_outbox SET status='delivered',delivered_at=statement_timestamp(),
 lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
 WHERE id=job AND lease_token=new_token AND status='leased' AND lease_until>statement_timestamp();
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>1 THEN RAISE EXCEPTION 'Current ACK failed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.notification_outbox WHERE id=job AND status='delivered' AND attempt_count=2)
 THEN RAISE EXCEPTION 'Unexpected final delivery state'; END IF;
END $test$;
RESET ROLE;
COMMIT;
