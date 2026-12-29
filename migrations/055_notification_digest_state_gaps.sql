BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='054_notification_scope_revocation.sql') THEN RAISE EXCEPTION 'Migration 054 required'; END IF;
 IF current_database()='mikrotik_manager' AND (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner'))) THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
-- One last invalidation per recipient, bounded by recipient cardinality.
-- Existing append-only scope history stays intact for now.
CREATE TABLE public.notification_digest_state_gaps(
 recipient_id bigint PRIMARY KEY REFERENCES public.notification_recipients(id) ON DELETE RESTRICT,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION public.mkm_notify_digest_mark_gap(p_recipient bigint)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 INSERT INTO public.notification_digest_state_gaps AS g(recipient_id,changed_at)
 SELECT id,clock_timestamp() FROM public.notification_recipients WHERE id=p_recipient AND channel='email'
 ON CONFLICT(recipient_id) DO UPDATE SET changed_at=GREATEST(g.changed_at,EXCLUDED.changed_at)
$fn$;
-- Migration cannot attest a time interval before these guards existed.
INSERT INTO public.notification_digest_state_gaps(recipient_id)
 SELECT id FROM public.notification_recipients WHERE channel='email';
CREATE FUNCTION public.mkm_notify_digest_recipient_gap()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 IF TG_OP='INSERT' THEN PERFORM public.mkm_notify_digest_mark_gap(NEW.id);
 ELSIF OLD.enabled IS DISTINCT FROM NEW.enabled OR OLD.status IS DISTINCT FROM NEW.status
 OR OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.destination_lookup IS DISTINCT FROM NEW.destination_lookup
 THEN PERFORM public.mkm_notify_digest_mark_gap(NEW.id);
 END IF;
 RETURN NEW;
END
$fn$;
CREATE TRIGGER mkm_notify_digest_recipient_gap AFTER INSERT OR UPDATE ON public.notification_recipients
 FOR EACH ROW EXECUTE FUNCTION public.mkm_notify_digest_recipient_gap();
CREATE FUNCTION public.mkm_notify_digest_preference_gap()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 IF TG_OP='DELETE' THEN PERFORM public.mkm_notify_digest_mark_gap(OLD.recipient_id); RETURN OLD; END IF;
 IF TG_OP='INSERT' THEN PERFORM public.mkm_notify_digest_mark_gap(NEW.recipient_id);
 ELSIF OLD.digest_enabled IS DISTINCT FROM NEW.digest_enabled OR OLD.timezone IS DISTINCT FROM NEW.timezone
 OR OLD.local_time IS DISTINCT FROM NEW.local_time OR OLD.send_empty IS DISTINCT FROM NEW.send_empty
 THEN PERFORM public.mkm_notify_digest_mark_gap(NEW.recipient_id); END IF;
 RETURN NEW;
END
$fn$;
CREATE TRIGGER mkm_notify_digest_preference_gap AFTER INSERT OR UPDATE OR DELETE ON public.notification_email_preferences
 FOR EACH ROW EXECUTE FUNCTION public.mkm_notify_digest_preference_gap();
CREATE FUNCTION public.mkm_notify_digest_user_gap()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 INSERT INTO public.notification_digest_state_gaps AS g(recipient_id,changed_at)
 SELECT id,clock_timestamp() FROM public.notification_recipients WHERE user_id=NEW.id AND channel='email' ORDER BY id
 ON CONFLICT(recipient_id) DO UPDATE SET changed_at=GREATEST(g.changed_at,EXCLUDED.changed_at);
 RETURN NEW;
END
$fn$;
CREATE TRIGGER mkm_notify_digest_user_gap AFTER UPDATE OF is_active ON public.users
 FOR EACH ROW WHEN(OLD.is_active IS DISTINCT FROM NEW.is_active) EXECUTE FUNCTION public.mkm_notify_digest_user_gap();
CREATE FUNCTION public.mkm_notify_digest_monitor_gap()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE eid bigint;
BEGIN
 IF TG_OP='DELETE' THEN eid:=OLD.equipment_id;
 ELSE eid:=NEW.equipment_id; END IF;
 INSERT INTO public.notification_digest_state_gaps AS g(recipient_id,changed_at)
 SELECT a.recipient_id,clock_timestamp() FROM public.notification_equipment_scope a
 JOIN public.notification_recipients r ON r.id=a.recipient_id AND r.channel='email'
 WHERE a.equipment_id=eid ORDER BY a.recipient_id
 ON CONFLICT(recipient_id) DO UPDATE SET changed_at=GREATEST(g.changed_at,EXCLUDED.changed_at);
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END
$fn$;
CREATE TRIGGER mkm_notify_digest_monitor_toggle AFTER UPDATE OF enabled ON public.monitoring_settings
 FOR EACH ROW WHEN(OLD.enabled IS DISTINCT FROM NEW.enabled) EXECUTE FUNCTION public.mkm_notify_digest_monitor_gap();
CREATE TRIGGER mkm_notify_digest_monitor_lifecycle AFTER INSERT OR DELETE ON public.monitoring_settings
 FOR EACH ROW EXECUTE FUNCTION public.mkm_notify_digest_monitor_gap();

-- Explicit diagnostic: persisted-event coverage prerequisites. A candidate
-- is NOT an attestation of observation continuity or every policy decision.
CREATE FUNCTION public.mkm_notify_digest_history_guard(p_recipient bigint,p_from timestamptz,p_to timestamptz)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT CASE
 WHEN NOT public.mkm_notify_digest_coverage_candidate(p_recipient,p_from,p_to) THEN 'capture_or_scope_gap'
 WHEN NOT EXISTS(SELECT 1 FROM public.notification_digest_state_gaps WHERE recipient_id=p_recipient)
 OR EXISTS(SELECT 1 FROM public.notification_digest_state_gaps WHERE recipient_id=p_recipient AND changed_at>=p_from)
 THEN 'state_gap'
 WHEN EXISTS(
 SELECT 1 FROM public.monitoring_events e JOIN public.notification_equipment_scope a ON a.equipment_id=e.equipment_id
 WHERE a.recipient_id=p_recipient AND e.started_at<p_to AND (e.resolved_at IS NULL OR e.resolved_at>=p_from)
 AND NOT EXISTS(SELECT 1 FROM public.notification_email_digest_events l WHERE l.recipient_id=p_recipient AND l.event_id=e.id AND l.first_seen_at<=p_to)
 ) THEN 'unaccounted_event'
 ELSE 'candidate_only' END
$fn$;
REVOKE ALL ON public.notification_digest_state_gaps FROM PUBLIC,mikrotik_manager;
REVOKE ALL ON FUNCTION public.mkm_notify_digest_mark_gap(bigint),public.mkm_notify_digest_recipient_gap(),public.mkm_notify_digest_preference_gap(),public.mkm_notify_digest_user_gap(),public.mkm_notify_digest_monitor_gap(),public.mkm_notify_digest_history_guard(bigint,timestamptz,timestamptz) FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('055_notification_digest_state_gaps.sql');
COMMIT;
