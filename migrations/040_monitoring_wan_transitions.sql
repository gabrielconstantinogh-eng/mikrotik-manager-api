BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='039_monitoring_wan_state.sql')
 THEN RAISE EXCEPTION 'Migration 039 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(
 SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
-- Reserved persistence contract. No production caller until evidence attestation.
CREATE TABLE public.monitoring_wan_transition_state (
 equipment_id bigint PRIMARY KEY REFERENCES public.equipments(id) ON DELETE CASCADE,
 configuration_identity text NOT NULL CHECK(length(configuration_identity) BETWEEN 1 AND 256),
 confirmed_state text CHECK(confirmed_state IN ('primary_active','secondary_active','all_links_unavailable')),
 pending_state text CHECK(pending_state IN ('primary_active','secondary_active','all_links_unavailable')),
 consecutive_count integer NOT NULL CHECK(consecutive_count BETWEEN 0 AND 1),
 last_observation_at timestamptz NOT NULL,
 CHECK((pending_state IS NULL)=(consecutive_count=0)),
 CHECK(pending_state IS NULL OR pending_state IS DISTINCT FROM confirmed_state)
);
CREATE TABLE public.monitoring_wan_transitions (
 equipment_id bigint NOT NULL REFERENCES public.equipments(id) ON DELETE CASCADE,
 confirmed_at timestamptz NOT NULL,
 event_type text NOT NULL,
 from_state text NOT NULL,
 to_state text NOT NULL,
 active_interface_id bigint,
 PRIMARY KEY(equipment_id,confirmed_at),
 CHECK(
 (event_type='failover' AND from_state='primary_active' AND to_state='secondary_active')
 OR (event_type='failback' AND from_state='secondary_active' AND to_state='primary_active')
 OR (event_type='all_links_unavailable' AND from_state IN ('primary_active','secondary_active') AND to_state='all_links_unavailable')
 OR (event_type='connectivity_restored' AND from_state='all_links_unavailable' AND to_state IN ('primary_active','secondary_active'))
 ),
 CHECK((to_state='all_links_unavailable')=(active_interface_id IS NULL)),
 CHECK(active_interface_id IS NULL OR active_interface_id>0)
);
-- Historical interface identifiers are snapshots, not foreign keys to mutable inventory.
REVOKE ALL ON public.monitoring_wan_transition_state,public.monitoring_wan_transitions FROM PUBLIC;
-- Deliberately no application grants yet: no production writer is authorized.
INSERT INTO public.schema_migrations(version) VALUES('040_monitoring_wan_transitions.sql');
COMMIT;
