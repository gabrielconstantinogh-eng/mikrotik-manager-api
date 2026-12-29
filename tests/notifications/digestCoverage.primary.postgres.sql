BEGIN;
DO $test$
BEGIN
 IF public.mkm_notify_digest_coverage_candidate(9223372036854775807,statement_timestamp()-interval '1 hour',statement_timestamp()) THEN RAISE EXCEPTION 'Unknown recipient coverage'; END IF;
 UPDATE public.notification_runtime_control SET capture_enabled=true,changed_at=statement_timestamp()-interval '10 days';
 IF EXISTS(SELECT 1 FROM public.notification_runtime_control WHERE changed_at<statement_timestamp()) THEN RAISE EXCEPTION 'Capture epoch backdated'; END IF;
 UPDATE public.notification_runtime_control SET capture_enabled=false;
 IF public.mkm_notify_digest_coverage_candidate(1,statement_timestamp()-interval '1 hour',statement_timestamp()) THEN RAISE EXCEPTION 'Disabled capture coverage'; END IF;
 IF has_function_privilege('mikrotik_manager','public.mkm_notify_digest_coverage_candidate(bigint,timestamptz,timestamptz)','EXECUTE') THEN RAISE EXCEPTION 'Unexpected coverage grant'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_COVERAGE_GUARDS_OK
