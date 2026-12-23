-- Disposable PostgreSQL primary rehearsal only.
BEGIN;
DO $test$
DECLARE u bigint; r bigint; eq bigint; ev bigint; run bigint; job bigint;
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 THEN RAISE EXCEPTION 'Unexpected email rehearsal context'; END IF;
 IF has_table_privilege('mikrotik_manager','public.notification_email_digest_events','SELECT,INSERT,UPDATE,DELETE')
 OR has_function_privilege('mikrotik_manager','public.mkm_email_preferences_delivery_cancel()','EXECUTE')
 THEN RAISE EXCEPTION 'Unexpected email delivery grants'; END IF;
 INSERT INTO public.users(username,password_hash) VALUES('email-delivery-fixture','fixture') RETURNING id INTO u;
 INSERT INTO public.notification_recipients(user_id,channel,destination_lookup,destination_ciphertext,
 destination_nonce,destination_tag,status,enabled,verified_at)
 VALUES(u,'email',repeat('a',64),decode('01','hex'),decode(repeat('11',12),'hex'),
 decode(repeat('22',16),'hex'),'verified',true,statement_timestamp()) RETURNING id INTO r;
 INSERT INTO public.notification_email_preferences(recipient_id,urgent_enabled,digest_enabled,
 window_start_at,next_due_at,next_local_date)
 VALUES(r,true,true,'2026-12-22 21:00+00','2026-12-23 21:00+00','2026-12-23');
 INSERT INTO public.equipments(name,host,username) VALUES('Email fixture','192.0.2.43','fixture') RETURNING id INTO eq;
 INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message)
 VALUES(eq,'equipment_unreachable','critical','Fixture') RETURNING id INTO ev;
 INSERT INTO public.notification_email_digest_events(recipient_id,event_id) VALUES(r,ev);
 INSERT INTO public.notification_outbox(event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
 VALUES(ev,'opened','email',r::text,repeat('a',64),statement_timestamp()+interval '1 day') RETURNING id INTO job;
 INSERT INTO public.notification_digest_runs(recipient_id,local_date,timezone,local_time,window_start,window_end,send_empty,status)
 VALUES(r,'2026-12-23','America/Sao_Paulo','18:00','2026-12-22 21:00+00','2026-12-23 21:00+00',false,'pending') RETURNING id INTO run;
 BEGIN
  UPDATE public.notification_digest_runs SET status='queued' WHERE id=run;
  RAISE EXCEPTION 'Missing snapshot accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 UPDATE public.notification_digest_runs SET status='queued',snapshot='{}'::jsonb,next_attempt_at=statement_timestamp() WHERE id=run;
 BEGIN
  UPDATE public.notification_digest_runs SET status='leased' WHERE id=run;
  RAISE EXCEPTION 'Missing lease accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 UPDATE public.notification_digest_runs SET status='leased',attempt_count=1,lease_token='10000000-0000-4000-8000-000000000001',
 lease_until=statement_timestamp()+interval '60 seconds' WHERE id=run;
 UPDATE public.notification_email_preferences SET urgent_enabled=false WHERE recipient_id=r;
 IF NOT EXISTS(SELECT 1 FROM public.notification_outbox WHERE id=job AND status='cancelled')
 OR NOT EXISTS(SELECT 1 FROM public.notification_digest_runs WHERE id=run AND status='leased')
 THEN RAISE EXCEPTION 'Urgent opt-out crossed channels'; END IF;
 UPDATE public.notification_recipients SET enabled=false WHERE id=r;
 IF NOT EXISTS(SELECT 1 FROM public.notification_digest_runs WHERE id=run AND status='cancelled' AND lease_token IS NULL)
 OR EXISTS(SELECT 1 FROM public.notification_email_digest_events WHERE recipient_id=r)
 THEN RAISE EXCEPTION 'Recipient opt-out did not cancel digest'; END IF;
END $test$;
ROLLBACK;
\echo MKM_EMAIL_DELIVERY_OUTBOX_ACL_OK
