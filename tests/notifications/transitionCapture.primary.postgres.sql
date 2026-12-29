-- Disposable primary only; rollback all fixtures.
BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 THEN RAISE EXCEPTION 'Unexpected capture rehearsal context'; END IF;
 IF EXISTS(SELECT 1 FROM public.notification_runtime_control WHERE capture_enabled)
 THEN RAISE EXCEPTION 'Capture enabled by default'; END IF;
 IF has_table_privilege('mikrotik_manager','public.notification_transition_inbox','SELECT,INSERT,UPDATE,DELETE')
 OR has_table_privilege('mikrotik_manager','public.notification_runtime_control','SELECT,INSERT,UPDATE,DELETE')
 OR has_function_privilege('mikrotik_manager','public.mkm_capture_notification_transition()','EXECUTE')
 THEN RAISE EXCEPTION 'Unexpected monitor capture grants'; END IF;
END $guard$;
INSERT INTO public.equipments(name,host,username) VALUES('capture-fixture','192.0.2.49','fixture');
SET LOCAL ROLE mikrotik_manager;
INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message)
 SELECT id,'equipment_unreachable','critical','disabled capture' FROM public.equipments WHERE name='capture-fixture';
RESET ROLE;
DO $test$
BEGIN
 IF EXISTS(SELECT 1 FROM public.notification_transition_inbox) THEN RAISE EXCEPTION 'Disabled capture wrote inbox'; END IF;
END $test$;
UPDATE public.notification_runtime_control SET capture_enabled=true;
SET LOCAL ROLE mikrotik_manager;
UPDATE public.monitoring_events SET resolved_at=statement_timestamp() WHERE message='disabled capture';
INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message)
 SELECT id,'equipment_unreachable','critical','enabled capture' FROM public.equipments WHERE name='capture-fixture';
UPDATE public.monitoring_events SET resolved_at=statement_timestamp() WHERE message='enabled capture';
UPDATE public.monitoring_events SET details='{}'::jsonb WHERE message='enabled capture';
INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message,started_at,resolved_at)
 SELECT id,'wan_failover','warning','point fixture',statement_timestamp(),statement_timestamp()
 FROM public.equipments WHERE name='capture-fixture';
RESET ROLE;
DO $test$
BEGIN
 IF (SELECT count(*) FROM public.notification_transition_inbox)<>4
 OR (SELECT count(*) FROM public.notification_transition_inbox WHERE event_action='opened')<>1
 OR (SELECT count(*) FROM public.notification_transition_inbox WHERE event_action='resolved')<>2
 OR (SELECT count(*) FROM public.notification_transition_inbox WHERE event_action='occurred')<>1
 OR EXISTS(SELECT 1 FROM public.notification_transition_inbox WHERE path_verified OR route_scope_verified)
 THEN RAISE EXCEPTION 'Unexpected captured transitions'; END IF;
END $test$;
SAVEPOINT rollback_capture;
SET LOCAL ROLE mikrotik_manager;
INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message)
 SELECT id,'equipment_auth_error','warning','rollback fixture' FROM public.equipments WHERE name='capture-fixture';
ROLLBACK TO SAVEPOINT rollback_capture;
DO $test$
BEGIN
 IF (SELECT count(*) FROM public.notification_transition_inbox)<>4
 OR EXISTS(SELECT 1 FROM public.monitoring_events WHERE message='rollback fixture')
 THEN RAISE EXCEPTION 'Capture not atomic'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_TRANSITION_CAPTURE_OK
