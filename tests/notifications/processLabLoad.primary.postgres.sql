-- Only called in the disposable process lab, never as a migration.
BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 OR NOT EXISTS(SELECT 1 FROM public.users WHERE id=900001 AND username='process-lab-fixture')
 OR NOT EXISTS(SELECT 1 FROM public.notification_runtime_control WHERE singleton AND capture_enabled)
 THEN RAISE EXCEPTION 'Invalid load fixture'; END IF;
END $guard$;
INSERT INTO public.equipments(id,name,host,username) OVERRIDING SYSTEM VALUE
 SELECT 900100+i,'load-fixture-'||i,'198.51.100.'||(i+1),'fixture' FROM generate_series(0,99) i;
INSERT INTO public.monitoring_settings(equipment_id,enabled,password_ciphertext,password_nonce,password_auth_tag) SELECT id,true,decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex') FROM public.equipments WHERE id BETWEEN 900100 AND 900199;
INSERT INTO public.notification_equipment_scope(recipient_id,equipment_id)
 SELECT r.id,e.id FROM public.notification_recipients r CROSS JOIN public.equipments e
 WHERE r.user_id=900001 AND e.id BETWEEN 900100 AND 900199;
INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message)
 SELECT id,'equipment_unreachable','critical','load fixture' FROM public.equipments WHERE id BETWEEN 900100 AND 900199;
COMMIT;
