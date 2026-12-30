BEGIN;
SET LOCAL ROLE mikrotik_manager;
DO $test$
BEGIN
 IF EXISTS(SELECT 1 FROM public.mkm_notify_api_recipients(9223372036854775807,9223372036854775807,0,101))
 OR EXISTS(SELECT 1 FROM public.mkm_notify_api_preferences(9223372036854775807,9223372036854775807,1))
 OR EXISTS(SELECT 1 FROM public.mkm_notify_api_scope(9223372036854775807,9223372036854775807,1,0,101))
 OR EXISTS(SELECT 1 FROM public.mkm_notify_api_history(9223372036854775807,9223372036854775807,1,NULL,101))
 OR EXISTS(SELECT 1 FROM public.mkm_notify_api_digest_history(9223372036854775807,9223372036854775807,1,NULL,101))
 THEN RAISE EXCEPTION 'Unauthenticated read'; END IF;
 IF has_column_privilege(current_user,'public.notification_recipients','destination_ciphertext','SELECT')
 OR has_column_privilege(current_user,'public.notification_recipient_proofs','challenge_hash','SELECT')
 OR has_table_privilege(current_user,'public.notification_outbox','INSERT,UPDATE,DELETE')
 OR has_table_privilege(current_user,'public.notification_equipment_scope','INSERT,UPDATE,DELETE')
 THEN RAISE EXCEPTION 'Unexpected API privileges'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_API_READ_CONTRACTS_OK
