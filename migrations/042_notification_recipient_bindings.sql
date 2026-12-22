BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations
    WHERE version='041_notification_outbox_foundation.sql')
 THEN RAISE EXCEPTION 'Migration 041 required'; END IF;
 IF current_database()='mikrotik_manager' AND
  (current_user<>'mkm_primary_owner' OR NOT EXISTS(
   SELECT 1 FROM pg_database WHERE datname=current_database()
     AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
 -- Stage 12.3 has not been deployed. Do not invent recipients for rows
 -- written by any unexpected earlier activation of the outbox.
 IF EXISTS(SELECT 1 FROM public.notification_outbox)
 THEN RAISE EXCEPTION 'Outbox is not empty: recipient migration needs review'; END IF;
END $guard$;

-- Destination never lives in plaintext in the DB. HMAC lookup key is
-- separate from AES-GCM encryption key, managed outside PostgreSQL.
CREATE TABLE public.notification_recipients (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
 channel text NOT NULL CHECK(channel IN ('telegram','email')),
 destination_lookup text NOT NULL CHECK(destination_lookup ~ '^[a-f0-9]{64}$'),
 destination_ciphertext bytea NOT NULL
   CHECK(octet_length(destination_ciphertext) BETWEEN 1 AND 512),
 destination_nonce bytea NOT NULL CHECK(octet_length(destination_nonce)=12),
 destination_tag bytea NOT NULL CHECK(octet_length(destination_tag)=16),
 status text NOT NULL DEFAULT 'pending'
   CHECK(status IN ('pending','verified','revoked')),
 enabled boolean NOT NULL DEFAULT false,
 verified_at timestamptz,
 revoked_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(user_id,channel,destination_lookup),
 UNIQUE(id,channel),
 CHECK(
  (status='pending' AND enabled=false
   AND verified_at IS NULL AND revoked_at IS NULL) OR
  (status='verified' AND verified_at IS NOT NULL AND revoked_at IS NULL) OR
  (status='revoked' AND enabled=false AND revoked_at IS NOT NULL)
 ),
 CHECK(verified_at IS NULL OR verified_at>=created_at),
 CHECK(revoked_at IS NULL OR revoked_at>=created_at)
);

-- Server-issued random one-time challenge only; never store token plaintext.
-- Future adapters must deliver it to the destination through the chosen
-- provider and authenticate the callback before consuming it.
CREATE TABLE public.notification_recipient_proofs (
 recipient_id bigint PRIMARY KEY REFERENCES public.notification_recipients(id)
   ON DELETE CASCADE,
 challenge_hash text NOT NULL UNIQUE CHECK(challenge_hash ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 failed_attempts integer NOT NULL DEFAULT 0
   CHECK(failed_attempts BETWEEN 0 AND 5),
 CHECK(expires_at>created_at),
 CHECK(consumed_at IS NULL OR
       (consumed_at>=created_at AND consumed_at<=expires_at))
);
CREATE INDEX idx_notification_recipients_user ON
 public.notification_recipients(user_id,channel,status,id);

-- recipient_ref in migration 041 was explicitly reserved as a canonical
-- bigint string. Make it a real FK before activating any publisher/worker.
ALTER TABLE public.notification_outbox
 ADD COLUMN recipient_id bigint GENERATED ALWAYS AS (recipient_ref::bigint) STORED;
ALTER TABLE public.notification_outbox
 ADD CONSTRAINT notification_outbox_recipient_fk
 FOREIGN KEY(recipient_id,channel)
 REFERENCES public.notification_recipients(id,channel) ON DELETE RESTRICT;

REVOKE ALL ON public.notification_recipients,
 public.notification_recipient_proofs FROM PUBLIC,mikrotik_manager;
REVOKE ALL ON SEQUENCE public.notification_recipients_id_seq
 FROM PUBLIC,mikrotik_manager;
-- No runtime grants, no public enrollment endpoints or verification worker.
INSERT INTO public.schema_migrations(version)
 VALUES('042_notification_recipient_bindings.sql');
COMMIT;
