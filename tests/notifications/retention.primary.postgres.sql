BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 THEN RAISE EXCEPTION 'Unexpected retention rehearsal context'; END IF;
 IF has_function_privilege('mikrotik_manager','public.mkm_notification_maintenance(text)','EXECUTE')
 OR has_function_privilege('mkm_notify_email','public.mkm_notification_maintenance(text)','EXECUTE')
 OR has_table_privilege('mkm_notify_maintenance','public.notification_rate_buckets','DELETE')
 THEN RAISE EXCEPTION 'Unexpected retention ACL'; END IF;
END $guard$;
INSERT INTO public.notification_rate_buckets(bucket_key,window_start,used,expires_at)
 SELECT 'retention-fixture-'||n,statement_timestamp()-interval '4 days',1,statement_timestamp()-interval '1 day'
 FROM generate_series(1,101) n;
INSERT INTO public.notification_rate_buckets VALUES('retention-live',statement_timestamp(),1,statement_timestamp()+interval '2 days');
INSERT INTO public.telegram_update_receipts(bot_id,update_id,processed_at) VALUES
 (12345,1,statement_timestamp()-interval '31 days'),(12345,2,statement_timestamp());
SET LOCAL ROLE mkm_notify_maintenance;
DO $test$
BEGIN
 IF public.mkm_notification_maintenance('buckets')<>100 THEN RAISE EXCEPTION 'Batch limit failed'; END IF;
 IF public.mkm_notification_maintenance('buckets')<>1 THEN RAISE EXCEPTION 'Second batch failed'; END IF;
 IF public.mkm_notification_maintenance('buckets')<>0 THEN RAISE EXCEPTION 'Idempotence failed'; END IF;
 IF public.mkm_notification_maintenance('receipts')<>1 THEN RAISE EXCEPTION 'Receipt expiry failed'; END IF;
 BEGIN
  PERFORM public.mkm_notification_maintenance('arbitrary');
  RAISE EXCEPTION 'Invalid stage accepted' USING ERRCODE='XX000';
 EXCEPTION WHEN raise_exception THEN NULL;
 END;
END $test$;
RESET ROLE;
DO $test$
BEGIN
 IF (SELECT count(*) FROM public.notification_rate_buckets)<>1
 OR NOT EXISTS(SELECT 1 FROM public.notification_rate_buckets WHERE bucket_key='retention-live')
 OR (SELECT count(*) FROM public.telegram_update_receipts)<>1
 THEN RAISE EXCEPTION 'Fresh data deleted'; END IF;
END $test$;
ROLLBACK;
\echo MKM_NOTIFICATION_RETENTION_OK
