-- Committed state only in the isolated regression container.
BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 OR EXISTS(SELECT 1 FROM public.notification_outbox)
 OR EXISTS(SELECT 1 FROM public.notification_digest_runs)
 OR EXISTS(SELECT 1 FROM public.notification_transition_inbox)
 THEN RAISE EXCEPTION 'Unexpected restart fixture context'; END IF;
END $guard$;
INSERT INTO public.users(username,password_hash) VALUES('notification-restart-fixture','fixture');
INSERT INTO public.notification_recipients(user_id,channel,destination_lookup,destination_ciphertext,destination_nonce,destination_tag,status,enabled,verified_at)
 SELECT id,c,repeat(CASE c WHEN 'email' THEN 'a' ELSE 'b' END,64),decode('01','hex'),decode(repeat('11',12),'hex'),
 decode(repeat('22',16),'hex'),'verified',true,statement_timestamp()
 FROM public.users CROSS JOIN unnest(ARRAY['email','telegram']) c WHERE username='notification-restart-fixture';
INSERT INTO public.equipments(name,host,username) VALUES('notification-restart-fixture','192.0.2.51','fixture');
UPDATE public.notification_runtime_control SET capture_enabled=true;
INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message)
 SELECT id,'equipment_unreachable','critical','restart fixture' FROM public.equipments WHERE name='notification-restart-fixture';
UPDATE public.notification_runtime_control SET capture_enabled=false;
INSERT INTO public.notification_outbox(event_id,event_action,channel,recipient_ref,idempotency_key,expires_at,status,attempt_count,lease_token,lease_until)
 SELECT e.id,'opened',r.channel,r.id::text,repeat('e',64),statement_timestamp()+interval '1 day','leased',1,
 '10000000-0000-4000-8000-000000000001',statement_timestamp()-interval '1 second'
 FROM public.monitoring_events e CROSS JOIN public.notification_recipients r
 WHERE e.message='restart fixture' AND r.channel='telegram';
SELECT public.mkm_notify_pause_email(300);
COMMIT;
