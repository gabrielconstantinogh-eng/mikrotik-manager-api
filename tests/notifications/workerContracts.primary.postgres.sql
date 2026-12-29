BEGIN;
DO $test$
BEGIN
 IF has_function_privilege('mkm_notify_telegram','public.mkm_notify_scope_authorized(bigint,bigint)','EXECUTE')
 OR has_function_privilege('mkm_notify_email','public.mkm_notify_telegram_authorized(bigint,bigint)','EXECUTE')
 OR has_function_privilege('mkm_notify_publish','public.mkm_notify_poll_confirm(bigint,text)','EXECUTE')
 OR has_column_privilege('mkm_notify_publish','public.users','is_active','UPDATE')
 OR has_column_privilege('mkm_notify_publish','public.monitoring_settings','enabled','UPDATE')
 OR has_table_privilege('mkm_notify_poll','public.notification_recipient_proofs','UPDATE')
 OR has_table_privilege('mkm_notify_publish','public.notification_outbox','INSERT')
 THEN RAISE EXCEPTION 'Unexpected worker contract grants'; END IF;
 IF NOT has_function_privilege('mkm_notify_poll','public.mkm_notify_poll_confirm(bigint,text)','EXECUTE')
 OR NOT has_function_privilege('mkm_notify_digest','public.mkm_notify_digest_lock(bigint)','EXECUTE')
 THEN RAISE EXCEPTION 'Missing narrow contracts'; END IF;
END $test$;
SET LOCAL ROLE mkm_notify_poll;
DO $test$
BEGIN
 IF public.mkm_notify_poll_confirm(9223372036854775807,repeat('a',64))
 OR EXISTS(SELECT 1 FROM public.mkm_notify_poll_lock(9223372036854775807))
 THEN RAISE EXCEPTION 'Unknown recipient accepted'; END IF;
END $test$;
RESET ROLE;
SET LOCAL ROLE mkm_notify_digest;
DO $test$
BEGIN
 IF public.mkm_notify_digest_lock(9223372036854775807) THEN RAISE EXCEPTION 'Unknown digest recipient accepted'; END IF;
END $test$;
RESET ROLE;
ROLLBACK;
\echo MKM_NOTIFICATION_WORKER_CONTRACTS_OK
