-- Disposable PostgreSQL primary rehearsal only.
BEGIN;
DO $test$
DECLARE u bigint; r bigint; tg bigint; n integer;
BEGIN
 IF current_database()<>'mikrotik_manager' OR
 NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 THEN RAISE EXCEPTION 'Unexpected digest rehearsal context'; END IF;
 IF has_table_privilege('mikrotik_manager','public.notification_email_preferences','SELECT,INSERT,UPDATE,DELETE')
 OR has_table_privilege('mikrotik_manager','public.notification_digest_runs','SELECT,INSERT,UPDATE,DELETE')
 OR has_table_privilege('mikrotik_manager','public.notification_email_recurrence_markers','SELECT,INSERT,UPDATE,DELETE')
 OR has_sequence_privilege('mikrotik_manager','public.notification_digest_runs_id_seq','USAGE,SELECT,UPDATE')
 OR has_function_privilege('mikrotik_manager','public.mkm_next_digest_boundary(timestamptz,text,time without time zone)','EXECUTE')
 THEN RAISE EXCEPTION 'Unexpected digest grants'; END IF;
 IF (SELECT due_at FROM public.mkm_next_digest_boundary('2026-12-23 20:00+00','America/Sao_Paulo','18:00'))
 IS DISTINCT FROM '2026-12-23 21:00+00'::timestamptz
 THEN RAISE EXCEPTION 'Local time conversion failed'; END IF;
 IF (SELECT due_at FROM public.mkm_next_digest_boundary('2026-03-07 07:30+00','America/New_York','02:30'))
 IS DISTINCT FROM '2026-03-08 07:30+00'::timestamptz
 THEN RAISE EXCEPTION 'DST gap handling failed'; END IF;
 IF (SELECT due_at FROM public.mkm_next_digest_boundary('2026-10-31 05:30+00','America/New_York','01:30'))
 IS DISTINCT FROM '2026-11-01 06:30+00'::timestamptz
 THEN RAISE EXCEPTION 'DST overlap handling failed'; END IF;
 INSERT INTO public.users(username,password_hash) VALUES('digest-schedule-fixture','fixture') RETURNING id INTO u;
 INSERT INTO public.notification_recipients(user_id,channel,destination_lookup,destination_ciphertext,
 destination_nonce,destination_tag,status,enabled,verified_at)
 VALUES(u,'email',repeat('a',64),decode('01','hex'),decode(repeat('11',12),'hex'),
 decode(repeat('22',16),'hex'),'verified',true,statement_timestamp()) RETURNING id INTO r;
 INSERT INTO public.notification_recipients(user_id,channel,destination_lookup,destination_ciphertext,
 destination_nonce,destination_tag)
 VALUES(u,'telegram',repeat('b',64),decode('01','hex'),decode(repeat('11',12),'hex'),
 decode(repeat('22',16),'hex')) RETURNING id INTO tg;
 BEGIN
  INSERT INTO public.notification_email_preferences(recipient_id) VALUES(tg);
  RAISE EXCEPTION 'Telegram preference accepted';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 BEGIN
  INSERT INTO public.notification_email_preferences(recipient_id,digest_enabled) VALUES(r,true);
  RAISE EXCEPTION 'Enabled digest missing cursor accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 INSERT INTO public.notification_email_preferences(recipient_id,urgent_enabled,digest_enabled,
 window_start_at,next_due_at,next_local_date)
 VALUES(r,true,true,'2026-12-22 21:00+00','2026-12-23 21:00+00','2026-12-23');
 INSERT INTO public.notification_digest_runs(recipient_id,local_date,timezone,local_time,window_start,window_end,send_empty,status)
 VALUES(r,'2026-12-23','America/Sao_Paulo','18:00','2026-12-22 21:00+00','2026-12-23 21:00+00',false,'pending');
 INSERT INTO public.notification_digest_runs(recipient_id,local_date,timezone,local_time,window_start,window_end,send_empty,status)
 VALUES(r,'2026-12-23','UTC','22:00','2026-12-22 22:00+00','2026-12-23 22:00+00',false,'pending')
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>0 THEN RAISE EXCEPTION 'Duplicate local day accepted'; END IF;
 UPDATE public.notification_recipients SET enabled=false WHERE id=r;
 IF EXISTS(SELECT 1 FROM public.notification_email_preferences WHERE recipient_id=r
 AND (urgent_enabled OR digest_enabled OR next_due_at IS NOT NULL))
 OR EXISTS(SELECT 1 FROM public.notification_digest_runs WHERE recipient_id=r AND status='pending')
 THEN RAISE EXCEPTION 'Opt-out did not clear schedule'; END IF;
 UPDATE public.notification_recipients SET enabled=true WHERE id=r;
 IF EXISTS(SELECT 1 FROM public.notification_email_preferences WHERE recipient_id=r AND digest_enabled)
 THEN RAISE EXCEPTION 'Reenable restored digest without consent'; END IF;
END $test$;
ROLLBACK;
\echo MKM_EMAIL_DIGEST_SCHEDULE_ACL_OK
