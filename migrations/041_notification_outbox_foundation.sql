BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations
               WHERE version='040_monitoring_wan_transitions.sql')
 THEN RAISE EXCEPTION 'Migration 040 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(
  SELECT 1 FROM pg_database WHERE datname=current_database()
  AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;

-- Stage 12.3: dormant, durable delivery intentions only.
-- No chat id, email address, credential, rendered message or remote endpoint
-- is persisted here. recipient_ref is an opaque, canonical internal ID.
CREATE TABLE public.notification_outbox (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 event_id bigint NOT NULL REFERENCES public.monitoring_events(id) ON DELETE RESTRICT,
 event_action text NOT NULL CHECK(event_action IN ('opened','resolved','occurred')),
 channel text NOT NULL CHECK(channel IN ('telegram','email')),
 recipient_ref text NOT NULL
   CHECK(recipient_ref ~ '^[1-9][0-9]{0,18}$' AND
         (length(recipient_ref)<19 OR recipient_ref COLLATE "C" <= '9223372036854775807')),
 idempotency_key text NOT NULL UNIQUE
   CHECK(idempotency_key ~ '^[a-f0-9]{64}$'),
 status text NOT NULL DEFAULT 'queued'
   CHECK(status IN ('queued','leased','delivered','dead','cancelled','expired')),
 attempt_count integer NOT NULL DEFAULT 0
   CHECK(attempt_count BETWEEN 0 AND 12),
 not_before timestamptz NOT NULL DEFAULT now(),
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 lease_token uuid,
 lease_until timestamptz,
 delivered_at timestamptz,
 last_error_code text
   CHECK(last_error_code ~ '^[A-Z0-9_]{1,48}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT notification_outbox_one_delivery
  UNIQUE(event_id,event_action,channel,recipient_ref),
 CONSTRAINT notification_outbox_lease_consistency CHECK(
  (status='leased')=(lease_token IS NOT NULL AND lease_until IS NOT NULL)
 ),
 CONSTRAINT notification_outbox_delivery_consistency CHECK(
  (status='delivered')=(delivered_at IS NOT NULL)
 ),
 CONSTRAINT notification_outbox_expiry_order CHECK(expires_at>created_at),
 CONSTRAINT notification_outbox_schedule_order CHECK(next_attempt_at>=created_at)
);

CREATE INDEX idx_notification_outbox_due
 ON public.notification_outbox(next_attempt_at,id)
 WHERE status='queued';
CREATE INDEX idx_notification_outbox_expiring
 ON public.notification_outbox(expires_at,id)
 WHERE status IN ('queued','leased');
CREATE INDEX idx_notification_outbox_lease
 ON public.notification_outbox(lease_until,id)
 WHERE status='leased';

REVOKE ALL ON public.notification_outbox FROM PUBLIC,mikrotik_manager;
REVOKE ALL ON SEQUENCE public.notification_outbox_id_seq FROM PUBLIC,mikrotik_manager;
-- No grants to app, monitor, notification workers or API in this stage.
-- Worker identity, host/peer access and permission grants need separate review.
INSERT INTO public.schema_migrations(version)
 VALUES('041_notification_outbox_foundation.sql');
COMMIT;
