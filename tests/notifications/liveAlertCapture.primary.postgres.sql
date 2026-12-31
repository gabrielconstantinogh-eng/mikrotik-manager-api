-- Called only after the network-none marker and explicit operator action.
-- Assert exact fixture, no existing incidents or queued transitions.
BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager'
 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 OR NOT EXISTS(SELECT 1 FROM public.users WHERE id=930001 AND username='enrollment-lab-a')
 OR NOT EXISTS(SELECT 1 FROM public.equipments WHERE id=930001 AND name='enrollment-lab' AND host='192.0.2.95')
 OR (SELECT count(*) FROM public.equipments)<>1
 OR EXISTS(SELECT 1 FROM public.monitoring_events)
 OR EXISTS(SELECT 1 FROM public.notification_transition_inbox)
 OR EXISTS(SELECT 1 FROM public.notification_outbox)
 OR NOT EXISTS(SELECT 1 FROM public.notification_runtime_control WHERE singleton AND NOT capture_enabled)
 THEN RAISE EXCEPTION 'Invalid disposable live alert fixture'; END IF;
 UPDATE public.notification_runtime_control SET capture_enabled=true,changed_at=clock_timestamp() WHERE singleton;
 IF NOT FOUND THEN RAISE EXCEPTION 'Capture switch missing'; END IF;
END $guard$;
COMMIT;
