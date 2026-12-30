BEGIN;
SET LOCAL ROLE mikrotik_manager;
DO $test$
BEGIN
 IF public.mkm_notify_api_state(9223372036854775807,9223372036854775807,1,'enable')<>'unavailable'
 OR public.mkm_notify_api_set_scope(9223372036854775807,9223372036854775807,1,1,true)<>'unavailable'
 OR public.mkm_notify_api_set_preferences(9223372036854775807,9223372036854775807,1,true,true,false,'18:00','UTC')<>'unavailable'
 OR public.mkm_notify_api_set_preferences(1,1,1,true,true,true,'18:00','UTC')<>'invalid'
 THEN RAISE EXCEPTION 'Unauthorized configuration or empty digest accepted'; END IF;
 IF has_function_privilege(current_user,'public.mkm_notify_api_lock(bigint,bigint,bigint)','EXECUTE')
 OR has_table_privilege(current_user,'public.notification_recipients','INSERT,UPDATE,DELETE')
 OR has_table_privilege(current_user,'public.notification_email_preferences','INSERT,UPDATE,DELETE')
 OR has_table_privilege(current_user,'public.notification_equipment_scope','INSERT,UPDATE,DELETE')
 THEN RAISE EXCEPTION 'Unexpected configuration privilege'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_API_CONFIGURATION_OK
