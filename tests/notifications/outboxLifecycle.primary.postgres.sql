-- PostgreSQL 16, isolated database only; do not execute in production.
BEGIN;
DO $test$
DECLARE
 eq bigint; ev bigint; job bigint; retry_job bigint; expired_job bigint;
 claimed bigint; changed integer;
 old_token uuid := '10000000-0000-4000-8000-000000000001';
 new_token uuid := '20000000-0000-4000-8000-000000000002';
 expire_token uuid := '30000000-0000-4000-8000-000000000003';
BEGIN
 IF current_database()<>'mikrotik_manager' OR
  NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 THEN RAISE EXCEPTION 'Invalid disposable outbox context'; END IF;

 INSERT INTO public.equipments(name,host,username)
 VALUES('Lifecycle fixture','192.0.2.42','fixture') RETURNING id INTO eq;
 INSERT INTO public.monitoring_events
 (equipment_id,event_type,severity,message,started_at,resolved_at)
 VALUES(eq,'equipment_unreachable','critical','Lifecycle',now(),now())
 RETURNING id INTO ev;

 INSERT INTO public.notification_outbox
 (event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
 VALUES(ev,'resolved','telegram','1',repeat('1',64),statement_timestamp()+interval '1 day')
 RETURNING id INTO job;

 -- Atomic claim, exactly the same SELECT FOR UPDATE SKIP LOCKED pattern
 -- as the inactive notificationOutboxRepository.
 WITH chosen AS (
  SELECT id FROM public.notification_outbox
   WHERE channel='telegram' AND expires_at>statement_timestamp()
    AND attempt_count<12
    AND status='queued' AND not_before<=statement_timestamp()
    AND next_attempt_at<=statement_timestamp()
   ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
 )
 UPDATE public.notification_outbox o
 SET status='leased',attempt_count=o.attempt_count+1,
  lease_token=old_token,lease_until=statement_timestamp()+interval '60 seconds'
 FROM chosen c WHERE o.id=c.id RETURNING o.id INTO claimed;
 IF claimed IS DISTINCT FROM job THEN RAISE EXCEPTION 'Claim lost'; END IF;

 -- Simulated worker crash: expired lease becomes available again, without
 -- changing the delivered status or reusing the previous fencing token.
 UPDATE public.notification_outbox SET lease_until=statement_timestamp()-interval '1 second'
 WHERE id=job;
 claimed:=NULL;
 WITH chosen AS (
  SELECT id FROM public.notification_outbox
  WHERE channel='telegram' AND status='leased'
    AND lease_until<=statement_timestamp() AND expires_at>statement_timestamp()
    AND attempt_count<12
  ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
 )
 UPDATE public.notification_outbox o
 SET status='leased',attempt_count=o.attempt_count+1,
  lease_token=new_token,lease_until=statement_timestamp()+interval '60 seconds'
 FROM chosen c WHERE o.id=c.id RETURNING o.id INTO claimed;
 IF claimed IS DISTINCT FROM job THEN RAISE EXCEPTION 'Reclaim lost'; END IF;

 UPDATE public.notification_outbox SET status='delivered',
  delivered_at=statement_timestamp(),lease_token=NULL,lease_until=NULL
 WHERE id=job AND lease_token=old_token AND status='leased';
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed<>0 THEN RAISE EXCEPTION 'Stale lease acknowledged'; END IF;

 UPDATE public.notification_outbox SET status='delivered',
  delivered_at=statement_timestamp(),lease_token=NULL,lease_until=NULL
 WHERE id=job AND lease_token=new_token AND status='leased'
  AND lease_until>statement_timestamp();
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed<>1 THEN RAISE EXCEPTION 'Valid lease not acknowledged'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.notification_outbox
  WHERE id=job AND status='delivered' AND attempt_count=2
   AND delivered_at IS NOT NULL AND lease_token IS NULL)
 THEN RAISE EXCEPTION 'Invalid delivered state'; END IF;

 INSERT INTO public.notification_outbox
 (event_id,event_action,channel,recipient_ref,idempotency_key,expires_at,
  status,attempt_count,lease_token,lease_until)
 VALUES(ev,'opened','email','2',repeat('2',64),
  statement_timestamp()+interval '1 day','leased',1,expire_token,
  statement_timestamp()+interval '60 seconds')
 RETURNING id INTO retry_job;

 -- Retry after one failure: exponential 30s base, one-hour cap.
 UPDATE public.notification_outbox SET
  status=CASE WHEN expires_at<=statement_timestamp() THEN 'expired'
    WHEN attempt_count>=12 THEN 'dead' ELSE 'queued' END,
  next_attempt_at=statement_timestamp()+
   make_interval(secs => LEAST(3600.0,30.0*power(2.0,(attempt_count-1)::double precision))),
  lease_token=NULL,lease_until=NULL,last_error_code='RATE_LIMITED'
 WHERE id=retry_job AND lease_token=expire_token AND status='leased'
   AND lease_until>statement_timestamp();
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed<>1 THEN RAISE EXCEPTION 'Retry update failed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.notification_outbox
  WHERE id=retry_job AND status='queued' AND attempt_count=1
   AND last_error_code='RATE_LIMITED' AND lease_token IS NULL
   AND next_attempt_at BETWEEN statement_timestamp()+interval '29 seconds'
                           AND statement_timestamp()+interval '31 seconds')
 THEN RAISE EXCEPTION 'Backoff is not bounded'; END IF;

 INSERT INTO public.notification_outbox
 (event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
 VALUES(ev,'opened','email','3',repeat('3',64),statement_timestamp()+interval '1 day')
 RETURNING id INTO expired_job;
 UPDATE public.notification_outbox SET
  created_at=statement_timestamp()-interval '2 days',
  expires_at=statement_timestamp()-interval '1 day'
 WHERE id=expired_job;
 WITH selected AS (
  SELECT id FROM public.notification_outbox
   WHERE status IN ('queued','leased') AND expires_at<=statement_timestamp()
   ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED
 )
 UPDATE public.notification_outbox o SET
  status='expired',lease_token=NULL,lease_until=NULL
 FROM selected s WHERE o.id=s.id;
 IF NOT EXISTS(SELECT 1 FROM public.notification_outbox
  WHERE id=expired_job AND status='expired' AND lease_token IS NULL)
 THEN RAISE EXCEPTION 'Expired job not reconciled'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_OUTBOX_LIFECYCLE_OK
