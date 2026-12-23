BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='044_email_digest_schedule.sql')
 THEN RAISE EXCEPTION 'Migration 044 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(
 SELECT 1 FROM pg_database WHERE datname=current_database()
 AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;

-- Only eligible events observed by the trusted publisher while digest is on.
-- No external addresses, credentials, rendered content or free-form details.
CREATE TABLE public.notification_email_digest_events(
 recipient_id bigint NOT NULL,
 channel text NOT NULL DEFAULT 'email' CHECK(channel='email'),
 event_id bigint NOT NULL REFERENCES public.monitoring_events(id) ON DELETE RESTRICT,
 first_seen_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(recipient_id,event_id),
 FOREIGN KEY(recipient_id,channel) REFERENCES public.notification_recipients(id,channel) ON DELETE RESTRICT
);
CREATE INDEX idx_email_digest_event_ref ON public.notification_email_digest_events(event_id);

ALTER TABLE public.notification_digest_runs
 DROP CONSTRAINT notification_digest_runs_status_check;
ALTER TABLE public.notification_digest_runs
 ADD COLUMN snapshot jsonb,
 ADD COLUMN attempt_count integer NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 12),
 ADD COLUMN next_attempt_at timestamptz,
 ADD COLUMN lease_token uuid,
 ADD COLUMN lease_until timestamptz,
 ADD COLUMN delivered_at timestamptz,
 ADD COLUMN last_error_code text CHECK(last_error_code ~ '^[A-Z0-9_]{1,48}$'),
 ADD CONSTRAINT digest_run_status CHECK(status IN
 ('pending','skipped_expired','skipped_empty','queued','leased','delivered','dead','cancelled','expired')),
 ADD CONSTRAINT digest_run_lease CHECK((status='leased')=(lease_token IS NOT NULL AND lease_until IS NOT NULL)),
 ADD CONSTRAINT digest_run_delivery CHECK((status='delivered')=(delivered_at IS NOT NULL)),
 ADD CONSTRAINT digest_run_snapshot CHECK(
 (snapshot IS NULL OR (jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=2000000))
 AND (status NOT IN ('queued','leased','delivered','dead') OR (snapshot IS NOT NULL AND next_attempt_at IS NOT NULL))
 );
CREATE INDEX idx_digest_delivery_due ON public.notification_digest_runs(next_attempt_at,id) WHERE status='queued';
CREATE INDEX idx_digest_delivery_lease ON public.notification_digest_runs(lease_until,id) WHERE status='leased';

-- Extend the existing 044 trigger; no change to Telegram.
CREATE OR REPLACE FUNCTION public.mkm_email_schedule_recipient_disabled()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
 UPDATE public.notification_email_preferences SET urgent_enabled=false,digest_enabled=false,
 window_start_at=NULL,next_due_at=NULL,next_local_date=NULL,updated_at=statement_timestamp()
 WHERE recipient_id=NEW.id;
 UPDATE public.notification_digest_runs SET status='cancelled',lease_token=NULL,lease_until=NULL,
 updated_at=statement_timestamp() WHERE recipient_id=NEW.id AND status IN ('pending','queued','leased');
 UPDATE public.notification_outbox SET status='cancelled',lease_token=NULL,lease_until=NULL,
 updated_at=statement_timestamp() WHERE recipient_id=NEW.id AND channel='email' AND status IN ('queued','leased');
 DELETE FROM public.notification_email_digest_events WHERE recipient_id=NEW.id;
 RETURN NEW;
END
$fn$;
CREATE FUNCTION public.mkm_email_preferences_delivery_cancel()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
 IF OLD.urgent_enabled AND NOT NEW.urgent_enabled THEN
  UPDATE public.notification_outbox SET status='cancelled',lease_token=NULL,lease_until=NULL,
  updated_at=statement_timestamp() WHERE recipient_id=NEW.recipient_id AND channel='email' AND status IN ('queued','leased');
 END IF;
 IF (OLD.digest_enabled AND NOT NEW.digest_enabled) OR OLD.local_time<>NEW.local_time OR OLD.timezone<>NEW.timezone THEN
  UPDATE public.notification_digest_runs SET status='cancelled',lease_token=NULL,lease_until=NULL,
  updated_at=statement_timestamp() WHERE recipient_id=NEW.recipient_id AND status IN ('pending','queued','leased');
  DELETE FROM public.notification_email_digest_events WHERE recipient_id=NEW.recipient_id;
 END IF;
 RETURN NEW;
END
$fn$;
CREATE TRIGGER mkm_email_preferences_delivery_cancel AFTER UPDATE ON public.notification_email_preferences
 FOR EACH ROW EXECUTE FUNCTION public.mkm_email_preferences_delivery_cancel();
REVOKE ALL ON public.notification_email_digest_events FROM PUBLIC,mikrotik_manager;
REVOKE ALL ON FUNCTION public.mkm_email_preferences_delivery_cancel() FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('045_email_delivery_outbox.sql');
COMMIT;
