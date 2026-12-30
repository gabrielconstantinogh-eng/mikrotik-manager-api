BEGIN;
INSERT INTO public.users(id,username,password_hash) OVERRIDING SYSTEM VALUE VALUES(920001,'api-notify-a','fixture'),(920002,'api-notify-b','fixture');
INSERT INTO public.user_sessions(id,user_id,refresh_token_hash,expires_at) OVERRIDING SYSTEM VALUE VALUES
 (920001,920001,'fixture-notify-a',statement_timestamp()+interval '1 hour'),(920002,920002,'fixture-notify-b',statement_timestamp()+interval '1 hour');
INSERT INTO public.equipments(id,name,host,username) OVERRIDING SYSTEM VALUE VALUES(920001,'api-notify-equipment','192.0.2.94','fixture');
INSERT INTO public.monitoring_settings(equipment_id,enabled,password_ciphertext,password_nonce,password_auth_tag)
 VALUES(920001,true,decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'));
SET LOCAL ROLE mkm_notify_enroll;
DO $test$
DECLARE r record;
BEGIN
 SELECT * INTO r FROM public.mkm_notify_enrollment_prepare(920001,920001,'email',repeat('a',64),decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'),repeat('b',64),NULL);
 IF r.status IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'Enrollment refused'; END IF;
 PERFORM set_config('mkm.fixture.recipient',r.recipient_id,true);
END $test$;
RESET ROLE;
SET LOCAL ROLE mikrotik_manager;
DO $test$
DECLARE rid bigint:=current_setting('mkm.fixture.recipient')::bigint;
BEGIN
 IF (SELECT count(*) FROM public.mkm_notify_api_recipients(920001,920001,0,101))<>1
 OR EXISTS(SELECT 1 FROM public.mkm_notify_api_recipients(920002,920002,0,101))
 OR EXISTS(SELECT 1 FROM public.mkm_notify_api_recipients(920001,920002,0,101)) THEN RAISE EXCEPTION 'Read isolation'; END IF;
 IF (SELECT status FROM public.mkm_notify_api_confirm_email(920002,920002,rid,repeat('b',64))) IS DISTINCT FROM 'not_verifiable' THEN RAISE EXCEPTION 'Cross-user proof accepted'; END IF;
 IF (SELECT status FROM public.mkm_notify_api_confirm_email(920001,920001,rid,repeat('c',64))) IS DISTINCT FROM 'not_verifiable' THEN RAISE EXCEPTION 'Wrong proof accepted'; END IF;
 IF (SELECT status FROM public.mkm_notify_api_confirm_email(920001,920001,rid,repeat('b',64))) IS DISTINCT FROM 'verified' THEN RAISE EXCEPTION 'Correct proof refused'; END IF;
 IF (SELECT status FROM public.mkm_notify_api_confirm_email(920001,920001,rid,repeat('b',64))) IS DISTINCT FROM 'not_verifiable' THEN RAISE EXCEPTION 'Proof replay accepted'; END IF;
 IF EXISTS(SELECT 1 FROM public.mkm_notify_api_recipients(920001,920001,0,101) WHERE enabled OR status<>'verified') THEN RAISE EXCEPTION 'Unexpected enable'; END IF;
 IF public.mkm_notify_api_state(920002,920002,rid,'enable') IS DISTINCT FROM 'unavailable' THEN RAISE EXCEPTION 'Cross-user enable accepted'; END IF;
 IF public.mkm_notify_api_state(920001,920001,rid,'enable') IS DISTINCT FROM 'updated' THEN RAISE EXCEPTION 'Enable refused'; END IF;
 IF public.mkm_notify_api_set_scope(920001,920001,rid,920001,true) IS DISTINCT FROM 'updated' THEN RAISE EXCEPTION 'Scope refused'; END IF;
 IF public.mkm_notify_api_set_preferences(920001,920001,rid,true,true,false,'18:00','UTC') IS DISTINCT FROM 'updated' THEN RAISE EXCEPTION 'Preferences refused'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.mkm_notify_api_preferences(920001,920001,rid) WHERE digest_enabled AND urgent_enabled AND next_due_at IS NOT NULL)
 OR NOT EXISTS(SELECT 1 FROM public.mkm_notify_api_scope(920001,920001,rid,0,101) WHERE granted)
 THEN RAISE EXCEPTION 'Readback failed'; END IF;
 IF public.mkm_notify_api_state(920001,920001,rid,'revoke')<>'updated' THEN RAISE EXCEPTION 'Revocation failed'; END IF;
END $test$;
RESET ROLE;
DO $test$
DECLARE rid bigint:=current_setting('mkm.fixture.recipient')::bigint;
BEGIN
 IF EXISTS(SELECT 1 FROM public.notification_recipient_proofs WHERE recipient_id=rid)
 OR EXISTS(SELECT 1 FROM public.notification_equipment_scope WHERE recipient_id=rid)
 OR NOT EXISTS(SELECT 1 FROM public.notification_recipients WHERE id=rid AND status='revoked' AND NOT enabled)
 THEN RAISE EXCEPTION 'Revocation cleanup failed'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_API_ENROLLMENT_LIFECYCLE_OK
