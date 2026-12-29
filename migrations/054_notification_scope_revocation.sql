BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='053_notification_digest_coverage.sql') THEN RAISE EXCEPTION 'Migration 053 required'; END IF;
 IF current_database()='mikrotik_manager' AND (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner'))) THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
-- Revocation by the trusted owner: no new public grant-management endpoint.
-- Cancel old work rather than resurrect it when the scope is granted again.
CREATE FUNCTION public.mkm_notify_scope_revoked()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 UPDATE public.notification_outbox o SET status='cancelled',lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
 FROM public.monitoring_events e WHERE e.id=o.event_id AND e.equipment_id=OLD.equipment_id
 AND o.recipient_id=OLD.recipient_id AND o.status IN ('queued','leased');
 UPDATE public.notification_digest_runs SET status='cancelled',snapshot=NULL,lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
 WHERE recipient_id=OLD.recipient_id AND status IN ('pending','queued','leased');
 DELETE FROM public.notification_email_digest_events l USING public.monitoring_events e
 WHERE l.event_id=e.id AND e.equipment_id=OLD.equipment_id AND l.recipient_id=OLD.recipient_id;
 DELETE FROM public.notification_email_recurrence_markers WHERE recipient_id=OLD.recipient_id AND equipment_id=OLD.equipment_id;
 INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
 VALUES('notifications.scope.revoked','notification_recipient',OLD.recipient_id,jsonb_build_object('equipment_id',OLD.equipment_id::text));
 RETURN OLD;
END
$fn$;
CREATE TRIGGER mkm_notify_scope_revoked AFTER DELETE ON public.notification_equipment_scope
 FOR EACH ROW EXECUTE FUNCTION public.mkm_notify_scope_revoked();
-- No silent in-place reassignment; DELETE then INSERT creates a fresh grant.
CREATE FUNCTION public.mkm_notify_scope_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
 RAISE EXCEPTION 'Replace notification scope via delete and insert';
END
$fn$;
CREATE TRIGGER mkm_notify_scope_immutable BEFORE UPDATE ON public.notification_equipment_scope
 FOR EACH ROW EXECUTE FUNCTION public.mkm_notify_scope_immutable();
REVOKE ALL ON FUNCTION public.mkm_notify_scope_revoked(),public.mkm_notify_scope_immutable() FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('054_notification_scope_revocation.sql');
COMMIT;
