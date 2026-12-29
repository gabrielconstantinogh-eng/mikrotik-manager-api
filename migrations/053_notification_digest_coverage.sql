BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='052_notification_runtime_wiring.sql') THEN RAISE EXCEPTION 'Migration 052 required'; END IF;
 IF current_database()='mikrotik_manager' AND (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner'))) THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
-- Persistent conservative coverage invalidation. A new epoch starts after
-- every capture switch. The epoch cannot attest previous history.
CREATE FUNCTION public.mkm_notify_capture_epoch()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
 IF OLD.capture_enabled IS DISTINCT FROM NEW.capture_enabled THEN NEW.changed_at:=clock_timestamp();
 ELSE NEW.changed_at:=OLD.changed_at; END IF;
 RETURN NEW;
END
$fn$;
CREATE TRIGGER mkm_notify_capture_epoch BEFORE UPDATE ON public.notification_runtime_control
 FOR EACH ROW EXECUTE FUNCTION public.mkm_notify_capture_epoch();
CREATE TABLE public.notification_digest_coverage_gaps(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 recipient_id bigint NOT NULL REFERENCES public.notification_recipients(id) ON DELETE RESTRICT,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_notify_coverage_recipient ON public.notification_digest_coverage_gaps(recipient_id,recorded_at);
CREATE FUNCTION public.mkm_notify_scope_gap()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 IF TG_OP='DELETE' THEN
  INSERT INTO public.notification_digest_coverage_gaps(recipient_id) VALUES(OLD.recipient_id);
  RETURN OLD;
 END IF;
 IF TG_OP='UPDATE' THEN
  INSERT INTO public.notification_digest_coverage_gaps(recipient_id) VALUES(OLD.recipient_id);
 END IF;
 INSERT INTO public.notification_digest_coverage_gaps(recipient_id) VALUES(NEW.recipient_id);
 RETURN NEW;
END
$fn$;
CREATE TRIGGER mkm_notify_scope_gap AFTER INSERT OR UPDATE OR DELETE ON public.notification_equipment_scope
 FOR EACH ROW EXECUTE FUNCTION public.mkm_notify_scope_gap();
-- Necessary conditions only: not a proof that monitor observations were
-- complete, or that policy recorded every incident. Do NOT promote to a
-- positive coverage attestation in the runtime yet.
CREATE FUNCTION public.mkm_notify_digest_coverage_candidate(p_recipient bigint,p_from timestamptz,p_to timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT COALESCE(p_from<p_to AND p_to<=statement_timestamp() AND p_to-p_from<=interval '26 hours'
 AND EXISTS(SELECT 1 FROM public.notification_runtime_control WHERE singleton AND capture_enabled AND changed_at<=p_from)
 AND EXISTS(SELECT 1 FROM public.notification_recipients r JOIN public.users u ON u.id=r.user_id AND u.is_active
 JOIN public.notification_email_preferences p ON p.recipient_id=r.id AND p.digest_enabled
 WHERE r.id=p_recipient AND r.channel='email' AND r.enabled AND r.status='verified' AND r.verified_at<=p_from)
 AND EXISTS(SELECT 1 FROM public.notification_equipment_scope a WHERE a.recipient_id=p_recipient)
 AND NOT EXISTS(SELECT 1 FROM public.notification_equipment_scope a WHERE a.recipient_id=p_recipient AND
 (a.granted_at>p_from OR NOT public.mkm_notify_email_authorized(p_recipient,a.equipment_id)))
 AND NOT EXISTS(SELECT 1 FROM public.notification_digest_coverage_gaps g WHERE g.recipient_id=p_recipient AND g.recorded_at>=p_from)
 AND NOT EXISTS(SELECT 1 FROM public.notification_transition_inbox t JOIN public.notification_equipment_scope a ON a.equipment_id=t.equipment_id
 WHERE a.recipient_id=p_recipient AND t.status IN ('pending','expired') AND t.effective_at<=p_to
 AND (t.effective_at>=p_from OR EXISTS(SELECT 1 FROM public.monitoring_events e WHERE e.id=t.event_id AND (e.resolved_at IS NULL OR e.resolved_at>=p_from))))
 ,false)
$fn$;
REVOKE ALL ON public.notification_digest_coverage_gaps FROM PUBLIC,mikrotik_manager;
REVOKE ALL ON SEQUENCE public.notification_digest_coverage_gaps_id_seq FROM PUBLIC,mikrotik_manager;
REVOKE ALL ON FUNCTION public.mkm_notify_capture_epoch(),public.mkm_notify_scope_gap(),public.mkm_notify_digest_coverage_candidate(bigint,timestamptz,timestamptz) FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('053_notification_digest_coverage.sql');
COMMIT;
