BEGIN;
DO $test$
DECLARE u bigint; r bigint; e bigint; old_gap timestamptz;
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN RAISE EXCEPTION 'Unexpected fixture context'; END IF;
 INSERT INTO public.users(username,password_hash) VALUES('digest-state-gap-fixture','fixture') RETURNING id INTO u;
 INSERT INTO public.notification_recipients(user_id,channel,destination_lookup,destination_ciphertext,destination_nonce,destination_tag,status,enabled,verified_at)
 VALUES(u,'email',repeat('f',64),decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'),'verified',true,clock_timestamp()) RETURNING id INTO r;
 INSERT INTO public.notification_email_preferences(recipient_id) VALUES(r);
 IF NOT EXISTS(SELECT 1 FROM public.notification_digest_state_gaps WHERE recipient_id=r) THEN RAISE EXCEPTION 'Initial gap missing'; END IF;
 SELECT changed_at INTO old_gap FROM public.notification_digest_state_gaps WHERE recipient_id=r;
 PERFORM pg_sleep(0.01);
 UPDATE public.notification_email_preferences SET updated_at=clock_timestamp() WHERE recipient_id=r;
 IF (SELECT changed_at FROM public.notification_digest_state_gaps WHERE recipient_id=r)<>old_gap THEN RAISE EXCEPTION 'Routine update invalidated coverage'; END IF;
 UPDATE public.users SET is_active=false WHERE id=u;
 UPDATE public.users SET is_active=true WHERE id=u;
 IF (SELECT changed_at FROM public.notification_digest_state_gaps WHERE recipient_id=r)<=old_gap THEN RAISE EXCEPTION 'User reactivation erased gap'; END IF;
 IF public.mkm_notify_digest_history_guard(r,statement_timestamp()-interval '1 hour',statement_timestamp())='candidate_only' THEN RAISE EXCEPTION 'Incomplete history accepted'; END IF;
 IF has_function_privilege('mikrotik_manager','public.mkm_notify_digest_mark_gap(bigint)','EXECUTE')
 OR has_function_privilege('mkm_notify_digest','public.mkm_notify_digest_history_guard(bigint,timestamptz,timestamptz)','EXECUTE')
 THEN RAISE EXCEPTION 'Unexpected diagnostic grant'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_DIGEST_STATE_GAPS_OK
