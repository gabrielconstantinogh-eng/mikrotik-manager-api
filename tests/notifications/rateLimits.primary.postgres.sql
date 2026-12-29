BEGIN;
DO $test$
DECLARE i integer; a boolean; d integer;
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 THEN RAISE EXCEPTION 'Unexpected rate rehearsal context'; END IF;
 FOR i IN 1..10 LOOP
  SELECT allowed INTO a FROM public.mkm_notify_rate_email('1');
  IF a IS DISTINCT FROM true THEN RAISE EXCEPTION 'Premature recipient limit'; END IF;
 END LOOP;
 SELECT allowed,retry_after_seconds INTO a,d FROM public.mkm_notify_rate_email('1');
 IF a IS DISTINCT FROM false OR d<1 THEN RAISE EXCEPTION 'Recipient limit failed'; END IF;
 FOR i IN 1..3 LOOP
  SELECT allowed INTO a FROM public.mkm_notify_rate_challenge('telegram','2',repeat('a',64));
  IF a IS DISTINCT FROM true THEN RAISE EXCEPTION 'Premature challenge limit'; END IF;
 END LOOP;
 SELECT allowed INTO a FROM public.mkm_notify_rate_challenge('telegram','3',repeat('a',64));
 IF a IS DISTINCT FROM false THEN RAISE EXCEPTION 'Destination limit failed'; END IF;
 PERFORM public.mkm_notify_pause_email(120);
 SELECT allowed INTO a FROM public.mkm_notify_rate_digest('4');
 IF a IS DISTINCT FROM false THEN RAISE EXCEPTION 'Shared provider pause failed'; END IF;
 IF has_function_privilege('mkm_notify_telegram','public.mkm_notify_rate_email(text)','EXECUTE')
 OR has_function_privilege('mkm_notify_email','public.mkm_notification_reserve(text,text,text,text)','EXECUTE')
 OR has_function_privilege('mikrotik_manager','public.mkm_notify_rate_challenge(text,text,text)','EXECUTE')
 OR has_table_privilege('mkm_notify_email','public.notification_rate_buckets','SELECT,INSERT,UPDATE,DELETE')
 THEN RAISE EXCEPTION 'Unexpected rate grant'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_RATE_LIMITS_OK
