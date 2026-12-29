BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='048_notification_retention.sql')
 THEN RAISE EXCEPTION 'Migration 048 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database
 WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
-- Explicit opt-in scope; no backfill or global permission.
CREATE TABLE public.notification_equipment_scope(
 recipient_id bigint NOT NULL REFERENCES public.notification_recipients(id) ON DELETE RESTRICT,
 equipment_id bigint NOT NULL REFERENCES public.equipments(id) ON DELETE CASCADE,
 granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(recipient_id,equipment_id)
);
CREATE INDEX idx_notification_scope_equipment ON public.notification_equipment_scope(equipment_id,recipient_id);
-- No endpoint to create a grant yet. Only the reviewed owner can administer.
-- Read-only decisions are deliberately separate from the publisher's locks.
CREATE FUNCTION public.mkm_notify_scope_authorized(p_recipient bigint,p_equipment bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT EXISTS(
 SELECT 1 FROM public.notification_equipment_scope a
 JOIN public.notification_recipients r ON r.id=a.recipient_id AND r.status='verified' AND r.enabled
 JOIN public.users u ON u.id=r.user_id AND u.is_active
 JOIN public.monitoring_settings s ON s.equipment_id=a.equipment_id AND s.enabled
 JOIN public.equipments e ON e.id=a.equipment_id
 WHERE a.recipient_id=p_recipient AND a.equipment_id=p_equipment
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_decommission d
 WHERE d.original_equipment_id=e.id))
$fn$;
CREATE FUNCTION public.mkm_notify_scope_recipients(p_equipment bigint,p_captured timestamptz,p_limit integer)
RETURNS TABLE(id text,channel text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 IF p_limit IS NULL OR p_limit<1 OR p_limit>101 OR p_captured IS NULL
 THEN RAISE EXCEPTION 'Invalid scope request'; END IF;
 RETURN QUERY SELECT r.id::text,r.channel FROM public.notification_equipment_scope a
 JOIN public.notification_recipients r ON r.id=a.recipient_id
 WHERE a.equipment_id=p_equipment AND a.granted_at<=p_captured
 AND r.verified_at<=p_captured AND public.mkm_notify_scope_authorized(r.id,p_equipment)
 ORDER BY r.id LIMIT p_limit;
END
$fn$;
-- Scope for digest is NOT a coverage attestation. Until durable capture
-- coverage and historical grants are modeled, historyComplete stays false.
CREATE FUNCTION public.mkm_notify_scope_equipment(p_recipient bigint)
RETURNS TABLE(equipment_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT a.equipment_id::text FROM public.notification_equipment_scope a
 WHERE a.recipient_id=p_recipient AND public.mkm_notify_scope_authorized(p_recipient,a.equipment_id)
 ORDER BY a.equipment_id LIMIT 10001
$fn$;
REVOKE ALL ON public.notification_equipment_scope FROM PUBLIC,mikrotik_manager;
REVOKE ALL ON FUNCTION public.mkm_notify_scope_authorized(bigint,bigint),
 public.mkm_notify_scope_recipients(bigint,timestamptz,integer),
 public.mkm_notify_scope_equipment(bigint) FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('049_notification_equipment_scope.sql');
COMMIT;
