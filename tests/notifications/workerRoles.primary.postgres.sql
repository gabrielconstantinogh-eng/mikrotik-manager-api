BEGIN;
DO $guard$
DECLARE role_name text;
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 THEN RAISE EXCEPTION 'Unexpected role rehearsal context'; END IF;
 FOREACH role_name IN ARRAY ARRAY['mkm_notify_telegram','mkm_notify_poll','mkm_notify_email','mkm_notify_digest','mkm_notify_maintenance','mkm_notify_publish'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb)
  OR has_column_privilege(role_name,'public.users','password_hash','SELECT')
  OR has_column_privilege(role_name,'public.equipments','password_ciphertext','SELECT')
  OR has_column_privilege(role_name,'public.monitoring_settings','password_ciphertext','SELECT')
  OR has_table_privilege(role_name,'public.notification_runtime_control','INSERT,UPDATE,DELETE')
  THEN RAISE EXCEPTION 'Unexpected worker privilege: %',role_name; END IF;
 END LOOP;
END $guard$;
INSERT INTO public.users(username,password_hash) VALUES('worker-role-fixture','fixture');
INSERT INTO public.notification_recipients(user_id,channel,destination_lookup,destination_ciphertext,destination_nonce,destination_tag,status,enabled,verified_at)
 SELECT id,c,repeat(CASE c WHEN 'email' THEN 'a' ELSE 'b' END,64),decode('01','hex'),decode(repeat('11',12),'hex'),
 decode(repeat('22',16),'hex'),'verified',true,statement_timestamp()
 FROM public.users CROSS JOIN unnest(ARRAY['email','telegram']) c WHERE username='worker-role-fixture';
INSERT INTO public.equipments(name,host,username) VALUES('worker-role-fixture','192.0.2.50','fixture');
INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message)
 SELECT id,'equipment_unreachable','critical','role fixture' FROM public.equipments WHERE name='worker-role-fixture';
INSERT INTO public.notification_outbox(event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
 SELECT e.id,'opened',r.channel,r.id::text,repeat(CASE r.channel WHEN 'email' THEN 'c' ELSE 'd' END,64),statement_timestamp()+interval '1 day'
 FROM public.monitoring_events e CROSS JOIN public.notification_recipients r WHERE e.message='role fixture';
SET LOCAL ROLE mkm_notify_telegram;
DO $test$
BEGIN
 IF (SELECT count(*) FROM public.notification_outbox)<>1
 OR EXISTS(SELECT 1 FROM public.notification_outbox WHERE channel<>'telegram')
 OR EXISTS(SELECT 1 FROM public.notification_recipients WHERE channel<>'telegram')
 THEN RAISE EXCEPTION 'Telegram cross-channel visibility'; END IF;
 UPDATE public.notification_outbox SET status='cancelled' WHERE channel='email';
 IF FOUND THEN RAISE EXCEPTION 'Telegram changed email'; END IF;
END $test$;
RESET ROLE;
SET LOCAL ROLE mkm_notify_email;
DO $test$
BEGIN
 IF (SELECT count(*) FROM public.notification_outbox)<>1
 OR EXISTS(SELECT 1 FROM public.notification_outbox WHERE channel<>'email')
 OR EXISTS(SELECT 1 FROM public.notification_recipients WHERE channel<>'email')
 THEN RAISE EXCEPTION 'Email cross-channel visibility'; END IF;
END $test$;
RESET ROLE;
ROLLBACK;
\echo MKM_NOTIFICATION_WORKER_ROLES_OK
