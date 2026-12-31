BEGIN READ ONLY;
DO $guard$
DECLARE r text;
BEGIN
 IF current_database()<>'mikrotik_manager'
 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 OR NOT EXISTS(SELECT 1 FROM public.notification_runtime_control WHERE singleton AND NOT capture_enabled)
 OR EXISTS(SELECT 1 FROM public.notification_transition_inbox)
 OR EXISTS(SELECT 1 FROM public.notification_outbox)
 OR EXISTS(SELECT 1 FROM public.notification_recipients)
 OR EXISTS(SELECT 1 FROM public.notification_digest_runs)
 THEN RAISE EXCEPTION 'Invalid upgraded clone state'; END IF;
 IF (SELECT count(*) FROM pg_roles WHERE rolname LIKE 'mkm_notify_%')<>7 THEN RAISE EXCEPTION 'Notification role count'; END IF;
 FOREACH r IN ARRAY ARRAY['mkm_notify_publish','mkm_notify_telegram','mkm_notify_poll','mkm_notify_email','mkm_notify_digest','mkm_notify_maintenance','mkm_notify_enroll'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r AND NOT rolcanlogin AND NOT rolsuper AND NOT rolinherit AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication AND NOT rolbypassrls)
  OR has_column_privilege(r,'public.users','password_hash','SELECT')
  OR has_table_privilege(r,'public.monitoring_settings','SELECT')
  OR has_table_privilege(r,'public.notification_runtime_control','UPDATE')
  THEN RAISE EXCEPTION 'Excessive or missing role: %',r; END IF;
 END LOOP;
 IF has_schema_privilege('mikrotik_manager','public','CREATE')
 OR has_table_privilege('mikrotik_manager','public.notification_recipients','SELECT')
 OR has_table_privilege('mikrotik_manager','public.notification_outbox','INSERT')
 OR has_table_privilege('mikrotik_manager','public.notification_runtime_control','UPDATE')
 OR NOT has_function_privilege('mikrotik_manager','public.mkm_notify_api_recipients(bigint,bigint,bigint,integer)','EXECUTE')
 OR NOT has_function_privilege('mkm_notify_poll','public.mkm_notify_rate_telegram_start(text)','EXECUTE')
 OR has_function_privilege('mikrotik_manager','public.mkm_notify_rate_telegram_start(text)','EXECUTE')
 THEN RAISE EXCEPTION 'API/worker ACL mismatch'; END IF;
 IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('notification_outbox','notification_recipients','notification_recipient_proofs') AND c.relrowsecurity)<>3
 THEN RAISE EXCEPTION 'Missing RLS'; END IF;
END
$guard$;
SET LOCAL ROLE mikrotik_manager;
-- Actual restricted API SQL access; invalid session must fail closed.
SELECT count(*) FROM public.equipments;
DO $api$ BEGIN
 IF EXISTS(SELECT 1 FROM public.mkm_notify_api_recipients(9223372036854775807,9223372036854775807,NULL,1)) THEN RAISE EXCEPTION 'Invalid session returned recipients'; END IF;
END $api$;
RESET ROLE;
ROLLBACK;
