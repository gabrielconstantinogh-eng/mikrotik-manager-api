BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations
 WHERE version='042_notification_recipient_bindings.sql')
 THEN RAISE EXCEPTION 'Migration 042 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(
 SELECT 1 FROM pg_database WHERE datname=current_database()
 AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
-- Receipts contain no message, destination, challenge or bot token.
-- Namespace by immutable numeric bot identity, not mutable username.
CREATE TABLE public.telegram_update_receipts(
 bot_id bigint NOT NULL CHECK(bot_id>0),
 update_id bigint NOT NULL CHECK(update_id>=0),
 processed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(bot_id,update_id)
);
REVOKE ALL ON public.telegram_update_receipts FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version)
 VALUES('043_telegram_update_receipts.sql');
COMMIT;
