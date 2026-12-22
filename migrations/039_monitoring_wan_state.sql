BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='038_activation_lock_privileges.sql')
 THEN RAISE EXCEPTION 'Migration 038 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(
 SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
-- Latest diagnostic observation only. Historical transitions/outbox are separate.
CREATE TABLE public.monitoring_wan_state (
 equipment_id bigint PRIMARY KEY REFERENCES public.equipments(id) ON DELETE CASCADE,
 observed_at timestamptz NOT NULL,
 main_route_status text NOT NULL CHECK(main_route_status IN ('observed','unknown')),
 main_interface_id bigint,
 policy_status text NOT NULL CHECK(policy_status IN ('candidate','unknown')),
 policy_reason text CHECK(length(policy_reason)<=100),
 -- No verified state can be written until a subsequent reviewed migration.
 path_verified boolean NOT NULL DEFAULT false CHECK(path_verified=false),
 CHECK((main_route_status='observed')=(main_interface_id IS NOT NULL)),
 CHECK((policy_status='candidate')=(policy_reason IS NULL)),
 FOREIGN KEY(equipment_id,main_interface_id)
 REFERENCES public.monitoring_interfaces(equipment_id,id) ON DELETE CASCADE
);
REVOKE ALL ON public.monitoring_wan_state FROM PUBLIC;
DO $acl$
BEGIN
 IF current_database()='mikrotik_manager' THEN
  GRANT SELECT,INSERT,UPDATE ON public.monitoring_wan_state TO mikrotik_manager;
 END IF;
END $acl$;
INSERT INTO public.schema_migrations(version) VALUES('039_monitoring_wan_state.sql');
COMMIT;
