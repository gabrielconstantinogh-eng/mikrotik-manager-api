BEGIN;
DO $test$
DECLARE u bigint; r bigint; e bigint; ev bigint;
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN RAISE EXCEPTION 'Unexpected fixture context'; END IF;
 INSERT INTO public.users(username,password_hash) VALUES('scope-revoke-fixture','fixture') RETURNING id INTO u;
 INSERT INTO public.notification_recipients(user_id,channel,destination_lookup,destination_ciphertext,destination_nonce,destination_tag,status,enabled,verified_at)
 VALUES(u,'email',repeat('f',64),decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'),'verified',true,clock_timestamp()) RETURNING id INTO r;
 INSERT INTO public.equipments(name,host,username) VALUES('scope-revoke-fixture','192.0.2.81','fixture') RETURNING id INTO e;
 INSERT INTO public.monitoring_settings(equipment_id,enabled,password_ciphertext,password_nonce,password_auth_tag) VALUES(e,true,decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'));
 INSERT INTO public.notification_equipment_scope(recipient_id,equipment_id) VALUES(r,e);
 INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message) VALUES(e,'equipment_unreachable','critical','revoke fixture') RETURNING id INTO ev;
 INSERT INTO public.notification_outbox(event_id,event_action,channel,recipient_ref,idempotency_key,expires_at,status,attempt_count,lease_token,lease_until)
 VALUES(ev,'opened','email',r::text,repeat('a',64),statement_timestamp()+interval '1 day','leased',1,'10000000-0000-4000-8000-000000000001',statement_timestamp()+interval '1 minute');
 INSERT INTO public.notification_email_digest_events(recipient_id,event_id) VALUES(r,ev);
 DELETE FROM public.notification_equipment_scope WHERE recipient_id=r AND equipment_id=e;
 IF public.mkm_notify_scope_authorized(r,e) OR EXISTS(SELECT 1 FROM public.notification_email_digest_events WHERE recipient_id=r)
 OR NOT EXISTS(SELECT 1 FROM public.notification_outbox WHERE recipient_id=r AND status='cancelled' AND lease_token IS NULL)
 THEN RAISE EXCEPTION 'Revocation failed'; END IF;
 INSERT INTO public.notification_equipment_scope(recipient_id,equipment_id) VALUES(r,e);
 IF NOT EXISTS(SELECT 1 FROM public.notification_outbox WHERE recipient_id=r AND status='cancelled')
 THEN RAISE EXCEPTION 'Old work resurrected'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_SCOPE_REVOCATION_OK
