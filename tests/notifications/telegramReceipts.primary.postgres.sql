BEGIN;
DO $test$
BEGIN
 IF has_table_privilege('mikrotik_manager','public.telegram_update_receipts','SELECT')
 OR has_table_privilege('mikrotik_manager','public.telegram_update_receipts','INSERT')
 OR has_table_privilege('mikrotik_manager','public.telegram_update_receipts','UPDATE')
 OR has_table_privilege('mikrotik_manager','public.telegram_update_receipts','DELETE')
 THEN RAISE EXCEPTION 'Unexpected Telegram receipt grants'; END IF;
END $test$;
SET LOCAL ROLE mkm_primary_owner;
INSERT INTO public.telegram_update_receipts(bot_id,update_id) VALUES(123,10);
INSERT INTO public.telegram_update_receipts(bot_id,update_id) VALUES(123,10)
 ON CONFLICT DO NOTHING;
INSERT INTO public.telegram_update_receipts(bot_id,update_id) VALUES(456,10);
DO $test$
BEGIN
 IF (SELECT count(*) FROM public.telegram_update_receipts)<>2
 THEN RAISE EXCEPTION 'Receipt namespace or deduplication failed'; END IF;
 BEGIN
  INSERT INTO public.telegram_update_receipts(bot_id,update_id) VALUES(123,-1);
  RAISE EXCEPTION 'Invalid update accepted';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
END $test$;
SAVEPOINT receipt_rollback;
INSERT INTO public.telegram_update_receipts(bot_id,update_id) VALUES(123,11);
ROLLBACK TO SAVEPOINT receipt_rollback;
DO $test$
BEGIN
 IF EXISTS(SELECT 1 FROM public.telegram_update_receipts WHERE update_id=11)
 THEN RAISE EXCEPTION 'Receipt survived rollback'; END IF;
END $test$;
ROLLBACK;
\echo MKM_TELEGRAM_RECEIPTS_ACL_OK
