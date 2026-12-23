BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='043_telegram_update_receipts.sql')
 THEN RAISE EXCEPTION 'Migration 043 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(
 SELECT 1 FROM pg_database WHERE datname=current_database()
 AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;

CREATE TABLE public.notification_email_preferences(
 recipient_id bigint PRIMARY KEY,
 channel text NOT NULL DEFAULT 'email' CHECK(channel='email'),
 FOREIGN KEY(recipient_id,channel) REFERENCES public.notification_recipients(id,channel) ON DELETE RESTRICT,
 urgent_enabled boolean NOT NULL DEFAULT false,
 digest_enabled boolean NOT NULL DEFAULT false,
 send_empty boolean NOT NULL DEFAULT false,
 local_time time(0) NOT NULL DEFAULT '18:00' CHECK(local_time<time '24:00' AND extract(second FROM local_time)=0),
 timezone text NOT NULL DEFAULT 'America/Sao_Paulo' CHECK(length(timezone) BETWEEN 1 AND 100),
 window_start_at timestamptz,
 next_due_at timestamptz,
 next_local_date date,
 updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 CHECK((digest_enabled AND window_start_at IS NOT NULL AND next_due_at IS NOT NULL AND next_local_date IS NOT NULL)
 OR (NOT digest_enabled AND window_start_at IS NULL AND next_due_at IS NULL AND next_local_date IS NULL)),
 CHECK(next_due_at IS NULL OR (next_due_at>window_start_at AND next_due_at-window_start_at<=interval '26 hours'))
);
CREATE INDEX idx_email_preferences_due ON public.notification_email_preferences(next_due_at,recipient_id) WHERE digest_enabled;

-- Durable report identities, not delivery jobs. No message bodies or PII.
CREATE TABLE public.notification_digest_runs(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 recipient_id bigint NOT NULL,
 channel text NOT NULL DEFAULT 'email' CHECK(channel='email'),
 FOREIGN KEY(recipient_id,channel) REFERENCES public.notification_recipients(id,channel) ON DELETE RESTRICT,
 local_date date NOT NULL,
 timezone text NOT NULL CHECK(length(timezone) BETWEEN 1 AND 100),
 local_time time(0) NOT NULL CHECK(local_time<time '24:00' AND extract(second FROM local_time)=0),
 window_start timestamptz NOT NULL,
 window_end timestamptz NOT NULL,
 send_empty boolean NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','skipped_expired','cancelled')),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 UNIQUE(recipient_id,local_date),
 UNIQUE(recipient_id,window_end),
 CHECK(window_end>window_start AND window_end-window_start<=interval '26 hours')
);
CREATE INDEX idx_digest_runs_pending ON public.notification_digest_runs(window_end,id) WHERE status='pending';

-- Reserved per-recipient/link correlation cursor. Only update atomically
-- with a future urgent delivery intention. Historical IDs are snapshots.
CREATE TABLE public.notification_email_recurrence_markers(
 recipient_id bigint NOT NULL,
 channel text NOT NULL DEFAULT 'email' CHECK(channel='email'),
 FOREIGN KEY(recipient_id,channel) REFERENCES public.notification_recipients(id,channel) ON DELETE RESTRICT,
 equipment_id bigint NOT NULL CHECK(equipment_id>0),
 interface_id bigint NOT NULL CHECK(interface_id>0),
 last_enqueued_at timestamptz NOT NULL,
 PRIMARY KEY(recipient_id,equipment_id,interface_id)
);

-- Use PostgreSQL's timezone database, including its DST gap/overlap rules.
-- Strictly later than anchor; skip nonexistent/duplicate absolute boundaries.
CREATE FUNCTION public.mkm_next_digest_boundary(anchor_at timestamptz,zone_name text,wall_time time without time zone)
RETURNS TABLE(local_date date,due_at timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
 SELECT c.local_date,c.due_at
 FROM (
  SELECT d.day AS local_date,(d.day+wall_time) AT TIME ZONE zone_name AS due_at
  FROM generate_series(0,3) AS n(i)
  CROSS JOIN LATERAL (SELECT (anchor_at AT TIME ZONE zone_name)::date+n.i AS day) d
  WHERE EXISTS(SELECT 1 FROM pg_timezone_names z WHERE z.name=zone_name)
 ) c
 WHERE c.due_at>anchor_at
 ORDER BY c.due_at,c.local_date LIMIT 1
$fn$;

-- Disable/revoke clears future preferences and cancels pending report
-- identities in the same transaction. Invoker rights; no new elevated role.
CREATE FUNCTION public.mkm_email_schedule_recipient_disabled()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
 UPDATE public.notification_email_preferences SET urgent_enabled=false,digest_enabled=false,
 window_start_at=NULL,next_due_at=NULL,next_local_date=NULL,updated_at=statement_timestamp()
 WHERE recipient_id=NEW.id;
 UPDATE public.notification_digest_runs SET status='cancelled',updated_at=statement_timestamp()
 WHERE recipient_id=NEW.id AND status='pending';
 RETURN NEW;
END
$fn$;
CREATE TRIGGER mkm_email_schedule_recipient_disabled
 AFTER UPDATE OF enabled,status ON public.notification_recipients
 FOR EACH ROW WHEN (OLD.channel='email' AND
 ((OLD.enabled AND NOT NEW.enabled) OR (OLD.status<>'revoked' AND NEW.status='revoked')))
 EXECUTE FUNCTION public.mkm_email_schedule_recipient_disabled();

REVOKE ALL ON public.notification_email_preferences,public.notification_digest_runs,
 public.notification_email_recurrence_markers FROM PUBLIC,mikrotik_manager;
REVOKE ALL ON SEQUENCE public.notification_digest_runs_id_seq FROM PUBLIC,mikrotik_manager;
REVOKE ALL ON FUNCTION public.mkm_next_digest_boundary(timestamptz,text,time without time zone),
 public.mkm_email_schedule_recipient_disabled() FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('044_email_digest_schedule.sql');
COMMIT;
