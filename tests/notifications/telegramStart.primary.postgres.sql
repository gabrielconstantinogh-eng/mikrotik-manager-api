BEGIN;
DO $test$
BEGIN
 IF has_function_privilege('mikrotik_manager','public.mkm_notify_rate_telegram_start(text)','EXECUTE')
 OR has_function_privilege('mkm_notify_telegram','public.mkm_notify_rate_telegram_start(text)','EXECUTE')
 OR NOT has_function_privilege('mkm_notify_poll','public.mkm_notify_rate_telegram_start(text)','EXECUTE')
 THEN RAISE EXCEPTION 'Unexpected start ACL'; END IF;
END $test$;
SET LOCAL ROLE mkm_notify_poll;
DO $test$
BEGIN
 IF public.mkm_notify_rate_telegram_start(repeat('a',64)) IS DISTINCT FROM true
 OR public.mkm_notify_rate_telegram_start(repeat('a',64)) IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'Start reservation denied'; END IF;
 IF public.mkm_notify_rate_telegram_start(repeat('a',64)) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Start budget exceeded'; END IF;
 IF public.mkm_notify_rate_telegram_start(repeat('b',64)) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Other chat denied'; END IF;
 PERFORM public.mkm_notify_pause_telegram(60);
 IF public.mkm_notify_rate_telegram_start(repeat('c',64)) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Pause ignored'; END IF;
END $test$;
RESET ROLE;
ROLLBACK;
\echo MKM_TELEGRAM_START_BUDGET_OK
