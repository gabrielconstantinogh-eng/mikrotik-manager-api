BEGIN;
DO $test$
DECLARE u bigint; r bigint; e bigint; e2 bigint; t timestamptz;
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 THEN RAISE EXCEPTION 'Unexpected fixture context'; END IF;
 INSERT INTO public.users(username,password_hash) VALUES('notify-scope-fixture','fixture') RETURNING id INTO u;
 INSERT INTO public.notification_recipients(user_id,channel,destination_lookup,destination_ciphertext,destination_nonce,destination_tag,status,enabled,verified_at)
 VALUES(u,'email',repeat('f',64),decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'),'verified',true,clock_timestamp()) RETURNING id INTO r;
 INSERT INTO public.equipments(name,host,username) VALUES('scope-one','192.0.2.61','fixture') RETURNING id INTO e;
 INSERT INTO public.equipments(name,host,username) VALUES('scope-two','192.0.2.62','fixture') RETURNING id INTO e2;
 INSERT INTO public.monitoring_settings(equipment_id,enabled,password_ciphertext,password_nonce,password_auth_tag) VALUES(e,true,decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex')),(e2,true,decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'));
 IF public.mkm_notify_scope_authorized(r,e) THEN RAISE EXCEPTION 'Implicit authorization'; END IF;
 t:=clock_timestamp()-interval '1 second';
 INSERT INTO public.notification_equipment_scope(recipient_id,equipment_id) VALUES(r,e);
 IF NOT public.mkm_notify_scope_authorized(r,e) OR public.mkm_notify_scope_authorized(r,e2)
 THEN RAISE EXCEPTION 'Scope isolation failed'; END IF;
 IF EXISTS(SELECT 1 FROM public.mkm_notify_scope_recipients(e,t,101))
 THEN RAISE EXCEPTION 'Retroactive grant'; END IF;
 IF (SELECT count(*) FROM public.mkm_notify_scope_recipients(e,clock_timestamp(),101))<>1
 THEN RAISE EXCEPTION 'Authorized recipient missing'; END IF;
 UPDATE public.users SET is_active=false WHERE id=u;
 IF public.mkm_notify_scope_authorized(r,e) THEN RAISE EXCEPTION 'Inactive user authorized'; END IF;
 UPDATE public.users SET is_active=true WHERE id=u;
 UPDATE public.monitoring_settings SET enabled=false WHERE equipment_id=e;
 IF public.mkm_notify_scope_authorized(r,e) THEN RAISE EXCEPTION 'Disabled monitoring authorized'; END IF;
 IF has_table_privilege('mkm_notify_publish','public.notification_equipment_scope','INSERT,UPDATE,DELETE')
 OR has_function_privilege('mikrotik_manager','public.mkm_notify_scope_authorized(bigint,bigint)','EXECUTE')
 OR has_function_privilege('mkm_notify_email','public.mkm_notify_scope_recipients(bigint,timestamptz,integer)','EXECUTE')
 THEN RAISE EXCEPTION 'Unexpected scope privilege'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_EQUIPMENT_SCOPE_OK
