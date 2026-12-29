-- DBA-only transaction fragment, after 046. NOLOGIN until peer isolation
-- and full worker contracts have been reviewed. Never run automatically.
BEGIN;
SET LOCAL search_path=pg_catalog,public;
DO $guard$
DECLARE role_name text;
BEGIN
 IF current_database()<>'mikrotik_manager'
 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 OR NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='046_notification_transition_capture.sql')
 OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner'))
 THEN RAISE EXCEPTION 'Notification role rehearsal prerequisite missing'; END IF;
 FOREACH role_name IN ARRAY ARRAY['mkm_notify_telegram','mkm_notify_poll','mkm_notify_email',
 'mkm_notify_digest','mkm_notify_maintenance','mkm_notify_publish'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name)
  THEN RAISE EXCEPTION 'Notification role already exists: %',role_name; END IF;
  EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',role_name);
  EXECUTE format('GRANT CONNECT ON DATABASE mikrotik_manager TO %I',role_name);
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I',role_name);
 END LOOP;
END $guard$;

-- Scope by role, not merely by a WHERE clause in JavaScript.
-- Owner/superuser remain the controlled administrative boundary.
ALTER TABLE public.notification_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_recipient_proofs ENABLE ROW LEVEL SECURITY;
CREATE POLICY notify_telegram_outbox ON public.notification_outbox TO mkm_notify_telegram USING(channel='telegram') WITH CHECK(channel='telegram');
CREATE POLICY notify_email_outbox ON public.notification_outbox TO mkm_notify_email USING(channel='email') WITH CHECK(channel='email');
CREATE POLICY notify_maintenance_outbox ON public.notification_outbox TO mkm_notify_maintenance USING(true) WITH CHECK(true);
CREATE POLICY notify_telegram_recipient ON public.notification_recipients FOR SELECT TO mkm_notify_telegram USING(channel='telegram');
CREATE POLICY notify_email_recipient ON public.notification_recipients FOR SELECT TO mkm_notify_email,mkm_notify_digest USING(channel='email');
CREATE POLICY notify_poll_recipient ON public.notification_recipients TO mkm_notify_poll USING(channel='telegram' AND status='pending')
 WITH CHECK(channel='telegram' AND status IN ('pending','verified') AND NOT enabled);
-- Proof updates are confined to pending Telegram recipients.
CREATE POLICY notify_poll_proof ON public.notification_recipient_proofs TO mkm_notify_poll
 USING(EXISTS(SELECT 1 FROM public.notification_recipients r WHERE r.id=recipient_id AND r.channel='telegram' AND r.status='pending'))
 WITH CHECK(EXISTS(SELECT 1 FROM public.notification_recipients r WHERE r.id=recipient_id AND r.channel='telegram' AND r.status='pending'));

GRANT SELECT(id,is_active) ON public.users TO mkm_notify_telegram,mkm_notify_email,mkm_notify_digest,mkm_notify_poll;
GRANT SELECT(id,equipment_id,interface_id,event_type,severity,started_at,resolved_at)
 ON public.monitoring_events TO mkm_notify_telegram,mkm_notify_email,mkm_notify_digest;
GRANT SELECT(id,user_id,channel,status,enabled,destination_ciphertext,destination_nonce,destination_tag)
 ON public.notification_recipients TO mkm_notify_telegram,mkm_notify_email,mkm_notify_digest,mkm_notify_poll;
GRANT SELECT ON public.notification_outbox TO mkm_notify_telegram,mkm_notify_email;
GRANT UPDATE(status,attempt_count,lease_token,lease_until,updated_at,delivered_at,last_error_code,next_attempt_at)
 ON public.notification_outbox TO mkm_notify_telegram,mkm_notify_email;
GRANT SELECT(recipient_id,urgent_enabled) ON public.notification_email_preferences TO mkm_notify_email;
-- Digest sender shares its own queue only. Scheduler/materializer need
-- controlled lock/write functions in the next lot, not broad user updates.
GRANT SELECT(recipient_id,digest_enabled) ON public.notification_email_preferences TO mkm_notify_digest;
GRANT SELECT ON public.notification_digest_runs TO mkm_notify_digest;
GRANT UPDATE(status,attempt_count,lease_token,lease_until,updated_at,delivered_at,last_error_code,next_attempt_at)
 ON public.notification_digest_runs TO mkm_notify_digest;
GRANT SELECT ON public.notification_outbox,public.notification_digest_runs TO mkm_notify_maintenance;
GRANT UPDATE(status,lease_token,lease_until,updated_at) ON public.notification_outbox,public.notification_digest_runs TO mkm_notify_maintenance;
-- Polling receipts isolated. Proof confirmation needs lock/audit contracts
-- and remains intentionally ungranted until those functions are defined.
GRANT SELECT,INSERT ON public.telegram_update_receipts TO mkm_notify_poll;
GRANT SELECT ON public.notification_transition_inbox TO mkm_notify_publish;
-- No UPDATE/INSERT on inbox, no recipient fanout yet. No grant on
-- equipment credentials, users.password_hash, or provider keys.
COMMIT;
