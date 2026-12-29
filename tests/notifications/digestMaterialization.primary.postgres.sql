BEGIN;
SET LOCAL ROLE mkm_notify_digest;
DO $test$
BEGIN
 IF EXISTS(SELECT 1 FROM public.mkm_notify_digest_recorded_scope(9223372036854775807,statement_timestamp()-interval '1 hour',statement_timestamp())) THEN RAISE EXCEPTION 'Unknown recipient authorized'; END IF;
 IF EXISTS(SELECT 1 FROM public.mkm_notify_digest_projection(9223372036854775807,9223372036854775807)) THEN RAISE EXCEPTION 'Unknown projection'; END IF;
 IF public.mkm_notify_digest_finalize(9223372036854775807,9223372036854775807,'queued','{}') THEN RAISE EXCEPTION 'Unknown run finalized'; END IF;
END $test$;
RESET ROLE;
DO $acl$
BEGIN
 IF has_column_privilege('mkm_notify_digest','public.notification_digest_runs','snapshot','UPDATE')
 OR has_function_privilege('mkm_notify_email','public.mkm_notify_digest_projection(bigint,bigint)','EXECUTE')
 OR has_function_privilege('mikrotik_manager','public.mkm_notify_digest_finalize(bigint,bigint,text,jsonb)','EXECUTE')
 THEN RAISE EXCEPTION 'Unexpected materialization privilege'; END IF;
END $acl$;
-- Positive SQL boundary fixture: simulate an established recorded-event
-- window by explicitly backdating only synthetic guard timestamps as DBA.
-- This is not proof of continuous real monitoring or a production bypass.
INSERT INTO public.users(id,username,password_hash) OVERRIDING SYSTEM VALUE VALUES(910001,'digest-positive-fixture','fixture');
INSERT INTO public.equipments(id,name,host,username) OVERRIDING SYSTEM VALUE VALUES(910001,'digest-positive-fixture','192.0.2.93','fixture');
INSERT INTO public.monitoring_settings(equipment_id,enabled,password_ciphertext,password_nonce,password_auth_tag)
 VALUES(910001,true,decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'));
INSERT INTO public.notification_recipients(id,user_id,channel,destination_lookup,destination_ciphertext,destination_nonce,destination_tag,status,enabled,created_at,verified_at)
 OVERRIDING SYSTEM VALUE VALUES(910001,910001,'email',repeat('d',64),decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'),'verified',true,statement_timestamp()-interval '3 hours',statement_timestamp()-interval '3 hours');
INSERT INTO public.notification_equipment_scope(recipient_id,equipment_id) VALUES(910001,910001);
INSERT INTO public.notification_email_preferences(recipient_id,digest_enabled,window_start_at,next_due_at,next_local_date)
 VALUES(910001,true,statement_timestamp()-interval '1 hour',statement_timestamp()+interval '1 hour',current_date);
UPDATE public.notification_runtime_control SET capture_enabled=true;
-- Disable only fixture guards transactionally; rollback restores them.
ALTER TABLE public.notification_runtime_control DISABLE TRIGGER mkm_notify_capture_epoch;
UPDATE public.notification_runtime_control SET changed_at=statement_timestamp()-interval '3 hours';
ALTER TABLE public.notification_runtime_control ENABLE TRIGGER mkm_notify_capture_epoch;
ALTER TABLE public.notification_equipment_scope DISABLE TRIGGER mkm_notify_scope_immutable;
ALTER TABLE public.notification_equipment_scope DISABLE TRIGGER mkm_notify_scope_gap;
UPDATE public.notification_equipment_scope SET granted_at=statement_timestamp()-interval '3 hours' WHERE recipient_id=910001;
ALTER TABLE public.notification_equipment_scope ENABLE TRIGGER mkm_notify_scope_immutable;
ALTER TABLE public.notification_equipment_scope ENABLE TRIGGER mkm_notify_scope_gap;
UPDATE public.notification_digest_coverage_gaps SET recorded_at=statement_timestamp()-interval '3 hours' WHERE recipient_id=910001;
UPDATE public.notification_digest_state_gaps SET changed_at=statement_timestamp()-interval '3 hours' WHERE recipient_id=910001;
INSERT INTO public.monitoring_events(id,equipment_id,event_type,severity,message,started_at)
 OVERRIDING SYSTEM VALUE VALUES(910001,910001,'equipment_unreachable','critical','digest-positive-fixture',statement_timestamp()-interval '90 minutes');
UPDATE public.notification_transition_inbox SET status='processed',processed_at=statement_timestamp() WHERE event_id=910001;
INSERT INTO public.notification_email_digest_events(recipient_id,event_id,first_seen_at) VALUES(910001,910001,statement_timestamp()-interval '89 minutes');
INSERT INTO public.notification_digest_runs(id,recipient_id,local_date,timezone,local_time,window_start,window_end,send_empty,status)
 OVERRIDING SYSTEM VALUE VALUES(910001,910001,current_date,'UTC','18:00',statement_timestamp()-interval '2 hours',statement_timestamp()-interval '1 hour',false,'pending');
SET LOCAL ROLE mkm_notify_digest;
DO $positive$
DECLARE d record;
BEGIN
 IF (SELECT count(*) FROM public.mkm_notify_digest_projection(910001,910001))<>1 THEN RAISE EXCEPTION 'Expected authorized event projection'; END IF;
 SELECT * INTO d FROM public.mkm_notify_digest_pending(910001,910001);
 IF NOT FOUND THEN RAISE EXCEPTION 'Expected pending run'; END IF;
 IF public.mkm_notify_digest_finalize(910001,910001,'queued','{"groups":[{"equipmentId":"910002"}]}'::jsonb) THEN RAISE EXCEPTION 'Unauthorized snapshot accepted'; END IF;
 IF NOT public.mkm_notify_digest_finalize(910001,910001,'queued',jsonb_build_object('coverage','recorded_events_only','from',d.window_start,'to',d.window_end,'groups',jsonb_build_array(jsonb_build_object('equipmentId','910001','interfaceId',NULL,'eventType','equipment_unreachable','severity','critical','opened',1,'resolved',0,'ongoing',1,'transitions',0,'incidentMs',1800000)),'opened',1,'resolved',0,'ongoing',1,'transitions',0,'affectedEquipmentCount',1))
 THEN RAISE EXCEPTION 'Authorized snapshot refused'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.notification_digest_runs WHERE id=910001 AND status='queued') THEN RAISE EXCEPTION 'Snapshot not queued'; END IF;
END $positive$;
RESET ROLE;
DELETE FROM public.notification_equipment_scope WHERE recipient_id=910001 AND equipment_id=910001;
DO $revoked$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.notification_digest_runs WHERE id=910001 AND status='cancelled' AND snapshot IS NULL) THEN RAISE EXCEPTION 'Snapshot survived revocation'; END IF;
END $revoked$;
ROLLBACK;
\echo MKM_NOTIFICATION_DIGEST_MATERIALIZATION_ACL_OK
