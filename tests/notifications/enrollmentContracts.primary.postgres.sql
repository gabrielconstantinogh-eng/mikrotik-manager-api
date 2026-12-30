BEGIN;
SET LOCAL ROLE mikrotik_manager;
DO $test$
BEGIN
 IF has_function_privilege(current_user,'public.mkm_notify_enrollment_prepare(bigint,bigint,text,text,bytea,bytea,bytea,text,bigint)','EXECUTE')
 OR has_function_privilege(current_user,'public.mkm_notify_enrollment_destination(bigint,bigint,bigint,text)','EXECUTE')
 OR (SELECT status FROM public.mkm_notify_api_confirm_email(9223372036854775807,9223372036854775807,1,repeat('a',64)))<>'not_verifiable'
 THEN RAISE EXCEPTION 'Unexpected API enrollment privilege'; END IF;
END $test$;
RESET ROLE;
SET LOCAL ROLE mkm_notify_enroll;
DO $test$
BEGIN
 IF has_table_privilege(current_user,'public.notification_recipients','INSERT,UPDATE,DELETE')
 OR has_column_privilege(current_user,'public.notification_recipients','destination_ciphertext','SELECT')
 OR has_function_privilege(current_user,'public.mkm_notify_api_confirm_email(bigint,bigint,bigint,text)','EXECUTE')
 OR (SELECT status FROM public.mkm_notify_enrollment_prepare(9223372036854775807,9223372036854775807,'email',repeat('a',64),decode('01','hex'),decode(repeat('11',12),'hex'),decode(repeat('22',16),'hex'),repeat('b',64),NULL))<>'unavailable'
 THEN RAISE EXCEPTION 'Unexpected broker privilege'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_ENROLLMENT_CONTRACTS_OK
