-- Disposable PostgreSQL 16 ACL and constraint rehearsal ONLY.
BEGIN;
DO $test$
DECLARE e bigint; ev bigint; delivery bigint;
BEGIN
 IF current_database()<>'mikrotik_manager' OR
    NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 THEN RAISE EXCEPTION 'Invalid notification rehearsal context'; END IF;
 IF has_table_privilege('mikrotik_manager','public.notification_outbox',
                        'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 OR has_sequence_privilege('mikrotik_manager',
                           'public.notification_outbox_id_seq','USAGE,SELECT,UPDATE')
 THEN RAISE EXCEPTION 'Unexpected notification outbox ACL'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations
               WHERE version='041_notification_outbox_foundation.sql')
 THEN RAISE EXCEPTION 'Migration 041 not registered'; END IF;

 INSERT INTO public.equipments(name,host,username)
  VALUES('Outbox fixture','192.0.2.41','fixture') RETURNING id INTO e;
 INSERT INTO public.monitoring_events
  (equipment_id,event_type,severity,message,started_at,resolved_at)
 VALUES(e,'equipment_unreachable','critical','Fixture',now(),now())
 RETURNING id INTO ev;

 INSERT INTO public.notification_outbox
  (event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
 VALUES(ev,'occurred','telegram','1',repeat('a',64),now()+interval '1 day')
 RETURNING id INTO delivery;
 IF NOT EXISTS(SELECT 1 FROM public.notification_outbox WHERE id=delivery
   AND status='queued' AND attempt_count=0 AND lease_token IS NULL
   AND delivered_at IS NULL)
 THEN RAISE EXCEPTION 'Invalid queued defaults'; END IF;

 BEGIN
  DELETE FROM public.monitoring_events WHERE id=ev;
  RAISE EXCEPTION 'Event source deleted while outbox depends on it';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;

 BEGIN
  INSERT INTO public.notification_outbox
   (event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
  VALUES(ev,'occurred','telegram','1',repeat('b',64),now()+interval '1 day');
  RAISE EXCEPTION 'Duplicate logical delivery accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;

 BEGIN
  INSERT INTO public.notification_outbox
   (event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
  VALUES(ev,'resolved','email','2',repeat('a',64),now()+interval '1 day');
  RAISE EXCEPTION 'Duplicate idempotency key accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;

 BEGIN
  UPDATE public.notification_outbox SET status='leased' WHERE id=delivery;
  RAISE EXCEPTION 'Lease without token accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;

 BEGIN
  UPDATE public.notification_outbox SET status='delivered' WHERE id=delivery;
  RAISE EXCEPTION 'Delivery without timestamp accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;

 BEGIN
  UPDATE public.notification_outbox SET attempt_count=13 WHERE id=delivery;
  RAISE EXCEPTION 'Unbounded retries accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;

 BEGIN
  UPDATE public.notification_outbox SET expires_at=created_at WHERE id=delivery;
  RAISE EXCEPTION 'Invalid expiration accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;

 BEGIN
  UPDATE public.notification_outbox SET recipient_ref='someone@example.org'
   WHERE id=delivery;
  RAISE EXCEPTION 'Recipient address accepted in outbox';
 EXCEPTION WHEN check_violation THEN NULL; END;

 BEGIN
  UPDATE public.notification_outbox SET channel='webhook' WHERE id=delivery;
  RAISE EXCEPTION 'Unreviewed delivery channel accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;

 BEGIN
  UPDATE public.notification_outbox SET last_error_code='https://example.org/key'
   WHERE id=delivery;
  RAISE EXCEPTION 'Leaky error code accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;

 UPDATE public.notification_outbox SET
  status='leased',attempt_count=1,
  lease_token='00000000-0000-4000-8000-000000000001',
  lease_until=now()+interval '1 minute'
 WHERE id=delivery;
 IF NOT EXISTS(SELECT 1 FROM public.notification_outbox WHERE id=delivery
               AND status='leased' AND lease_token IS NOT NULL)
 THEN RAISE EXCEPTION 'Lease transition failed'; END IF;

 UPDATE public.notification_outbox SET
  status='delivered',lease_token=NULL,lease_until=NULL,
  delivered_at=now() WHERE id=delivery;
 IF NOT EXISTS(SELECT 1 FROM public.notification_outbox WHERE id=delivery
               AND status='delivered' AND delivered_at IS NOT NULL
               AND lease_token IS NULL)
 THEN RAISE EXCEPTION 'Delivery transition failed'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_OUTBOX_SCHEMA_ACL_OK
