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
ROLLBACK;
\echo MKM_NOTIFICATION_DIGEST_MATERIALIZATION_ACL_OK
