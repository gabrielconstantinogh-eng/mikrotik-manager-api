BEGIN;
DO $guard$
BEGIN
 IF current_database()<>'mikrotik_manager' OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 OR NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='050_notification_worker_contracts.sql')
 THEN RAISE EXCEPTION 'Worker contracts prerequisite missing'; END IF;
END $guard$;
REVOKE EXECUTE ON FUNCTION public.mkm_notify_scope_authorized(bigint,bigint) FROM mkm_notify_email,mkm_notify_telegram;
GRANT EXECUTE ON FUNCTION public.mkm_notify_telegram_authorized(bigint,bigint) TO mkm_notify_telegram;
GRANT EXECUTE ON FUNCTION public.mkm_notify_email_authorized(bigint,bigint) TO mkm_notify_email;
GRANT EXECUTE ON FUNCTION public.mkm_notify_poll_lock(bigint),public.mkm_notify_poll_confirm(bigint,text) TO mkm_notify_poll;
-- Poller only sees encrypted pending recipient through lock contract.
REVOKE SELECT(id,user_id,channel,status,enabled,destination_ciphertext,destination_nonce,destination_tag)
 ON public.notification_recipients FROM mkm_notify_poll;
GRANT EXECUTE ON FUNCTION public.mkm_notify_lock_recipient(bigint,text,boolean),
 public.mkm_notify_lock_event(bigint),public.mkm_notify_publish_intent(bigint,text,text,bigint,text) TO mkm_notify_publish;
GRANT EXECUTE ON FUNCTION public.mkm_notify_digest_lock(bigint),
 public.mkm_next_digest_boundary(timestamptz,text,time without time zone) TO mkm_notify_digest;
-- No generic user or monitor UPDATE, no direct proof or outbox INSERT.
-- Remaining ledger/cursor/transition state writes require narrow contracts.
COMMIT;
