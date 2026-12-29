BEGIN;
DO $test$
DECLARE u bigint; r bigint; e bigint; other_e bigint; ev bigint; other_ev bigint; job bigint;
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 THEN RAISE EXCEPTION 'Unexpected lifecycle fixture context'; END IF;
 INSERT INTO public.users(username,password_hash) VALUES('notify-lifecycle-fixture','fixture') RETURNING id INTO u;
 INSERT INTO public.notification_recipients(user_id,channel,destination_lookup,destination_ciphertext,destination_nonce,destination_tag,status,enabled,verified_at)
 VALUES(u,'email',repeat('f',64),decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'),'verified',true,clock_timestamp()) RETURNING id INTO r;
 INSERT INTO public.equipments(name,host,username) VALUES('notify-retire','192.0.2.71','fixture') RETURNING id INTO e;
 INSERT INTO public.equipments(name,host,username) VALUES('notify-preserve','192.0.2.72','fixture') RETURNING id INTO other_e;
 INSERT INTO public.notification_equipment_scope(recipient_id,equipment_id) VALUES(r,e),(r,other_e);
 UPDATE public.notification_runtime_control SET capture_enabled=true;
 INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message) VALUES(e,'equipment_unreachable','critical','retire fixture') RETURNING id INTO ev;
 INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message) VALUES(other_e,'equipment_unreachable','critical','preserve fixture') RETURNING id INTO other_ev;
 UPDATE public.notification_runtime_control SET capture_enabled=false;
 INSERT INTO public.notification_outbox(event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
 VALUES(ev,'opened','email',r::text,repeat('a',64),statement_timestamp()+interval '1 day') RETURNING id INTO job;
 INSERT INTO public.notification_outbox(event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
 VALUES(other_ev,'opened','email',r::text,repeat('b',64),statement_timestamp()+interval '1 day');
 INSERT INTO public.notification_email_digest_events(recipient_id,event_id) VALUES(r,ev),(r,other_ev);
 INSERT INTO public.notification_digest_runs(recipient_id,local_date,timezone,local_time,window_start,window_end,send_empty,status)
 VALUES(r,current_date,'UTC','18:00',statement_timestamp()-interval '1 hour',statement_timestamp(),false,'pending');
 -- Exercise same internal cleanup used at managed enqueue. Keep event
 -- and terminal history during archive, then ordinary DELETE triggers purge.
 PERFORM public.mkm_notify_retire_equipment(e,false);
 IF NOT EXISTS(SELECT 1 FROM public.notification_outbox WHERE id=job AND status='cancelled')
 OR NOT EXISTS(SELECT 1 FROM public.monitoring_events WHERE id=ev)
 OR NOT EXISTS(SELECT 1 FROM public.notification_transition_inbox WHERE event_id=ev AND status='expired')
 OR NOT EXISTS(SELECT 1 FROM public.notification_digest_runs WHERE recipient_id=r AND status='cancelled')
 OR EXISTS(SELECT 1 FROM public.notification_equipment_scope WHERE equipment_id=e)
 THEN RAISE EXCEPTION 'Archive cleanup failed'; END IF;
 DELETE FROM public.equipments WHERE id=e;
 IF EXISTS(SELECT 1 FROM public.notification_outbox WHERE event_id=ev)
 OR EXISTS(SELECT 1 FROM public.notification_transition_inbox WHERE event_id=ev)
 OR EXISTS(SELECT 1 FROM public.notification_email_digest_events WHERE event_id=ev)
 OR EXISTS(SELECT 1 FROM public.monitoring_events WHERE id=ev)
 OR NOT EXISTS(SELECT 1 FROM public.notification_outbox WHERE event_id=other_ev AND status='queued')
 OR NOT EXISTS(SELECT 1 FROM public.notification_equipment_scope WHERE equipment_id=other_e AND recipient_id=r)
 OR NOT EXISTS(SELECT 1 FROM public.notification_email_digest_events WHERE event_id=other_ev)
 OR NOT EXISTS(SELECT 1 FROM public.audit_logs WHERE action='notifications.equipment.purged' AND entity_id=e)
 THEN RAISE EXCEPTION 'Purge cleanup or isolation failed'; END IF;
 IF has_function_privilege('mikrotik_manager','public.mkm_notify_retire_equipment(bigint,boolean)','EXECUTE')
 OR has_function_privilege('mkm_notify_maintenance','public.mkm_notify_retire_equipment(bigint,boolean)','EXECUTE')
 THEN RAISE EXCEPTION 'Unexpected retirement grant'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_EQUIPMENT_LIFECYCLE_OK
