BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='045_email_delivery_outbox.sql')
 THEN RAISE EXCEPTION 'Migration 045 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(
 SELECT 1 FROM pg_database WHERE datname=current_database()
 AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;

-- Explicit DBA-controlled switch. Migration never enables capture.
CREATE TABLE public.notification_runtime_control(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 capture_enabled boolean NOT NULL DEFAULT false,
 changed_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
INSERT INTO public.notification_runtime_control(singleton) VALUES(true);
-- A transition is immutable; no destination, free text or credentials.
-- No cascading deletion: retention/decommission must explicitly reconcile.
CREATE TABLE public.notification_transition_inbox(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 event_id bigint NOT NULL REFERENCES public.monitoring_events(id) ON DELETE RESTRICT,
 equipment_id bigint NOT NULL CHECK(equipment_id>0),
 interface_id bigint CHECK(interface_id>0),
 event_type text NOT NULL CHECK(event_type IN
 ('equipment_unreachable','equipment_auth_error','equipment_tls_error','equipment_api_error',
 'link_interface_down','link_internet_down','link_packet_loss','link_high_latency',
 'wan_failover','wan_failback','wan_all_links_unavailable','wan_connectivity_restored')),
 severity text NOT NULL CHECK(severity IN ('info','warning','critical')),
 event_action text NOT NULL CHECK(event_action IN ('opened','resolved','occurred')),
 effective_at timestamptz NOT NULL,
 captured_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 path_verified boolean NOT NULL DEFAULT false,
 route_scope_verified boolean NOT NULL DEFAULT false,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processed','expired')),
 processed_at timestamptz,
 UNIQUE(event_id,event_action),
 CHECK((status='pending')=(processed_at IS NULL))
);
CREATE INDEX idx_notification_transition_pending ON public.notification_transition_inbox(id) WHERE status='pending';

-- The app already writes monitoring_events; it gains no new direct grants.
-- This narrowly scoped trigger writes only the NEW row's identifiers and
-- fixed evidence flags. Never reads recipients or contacts providers.
CREATE FUNCTION public.mkm_capture_notification_transition()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE action text; effective timestamptz;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.notification_runtime_control WHERE singleton AND capture_enabled)
 THEN RETURN NEW; END IF;
 IF NEW.event_type NOT IN ('equipment_unreachable','equipment_auth_error','equipment_tls_error','equipment_api_error',
 'link_interface_down','link_internet_down','link_packet_loss','link_high_latency',
 'wan_failover','wan_failback','wan_all_links_unavailable','wan_connectivity_restored')
 THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.event_type IN ('wan_failover','wan_failback','wan_connectivity_restored') THEN
   IF NEW.resolved_at IS DISTINCT FROM NEW.started_at THEN RETURN NEW; END IF;
   action:='occurred';effective:=NEW.started_at;
  ELSE
   IF NEW.resolved_at IS NOT NULL THEN RETURN NEW; END IF;
   action:='opened';effective:=NEW.started_at;
  END IF;
 ELSE
  IF OLD.resolved_at IS NOT NULL OR NEW.resolved_at IS NULL OR
   NEW.event_type IN ('wan_failover','wan_failback','wan_connectivity_restored')
  THEN RETURN NEW; END IF;
  action:='resolved';effective:=NEW.resolved_at;
 END IF;
 -- Link recovery observations currently preserve opening details. Do not
 -- reuse opening path evidence as proof of a new recovery observation.
 INSERT INTO public.notification_transition_inbox(event_id,equipment_id,interface_id,event_type,
  severity,event_action,effective_at,path_verified,route_scope_verified)
 VALUES(NEW.id,NEW.equipment_id,NEW.interface_id,NEW.event_type,NEW.severity,action,effective,
  action='opened' AND COALESCE(NEW.details->'pathVerified'='true'::jsonb,false),
  false)
 ON CONFLICT(event_id,event_action) DO NOTHING;
 RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.mkm_capture_notification_transition() FROM PUBLIC,mikrotik_manager;
CREATE TRIGGER mkm_capture_notification_transition
 AFTER INSERT OR UPDATE OF resolved_at ON public.monitoring_events
 FOR EACH ROW EXECUTE FUNCTION public.mkm_capture_notification_transition();
REVOKE ALL ON public.notification_runtime_control,public.notification_transition_inbox FROM PUBLIC,mikrotik_manager;
REVOKE ALL ON SEQUENCE public.notification_transition_inbox_id_seq FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('046_notification_transition_capture.sql');
COMMIT;
