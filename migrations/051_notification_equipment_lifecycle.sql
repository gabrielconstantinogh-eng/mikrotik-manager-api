BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='050_notification_worker_contracts.sql')
 THEN RAISE EXCEPTION 'Migration 050 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database
 WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;

-- Stop notifications when a managed equipment enters decommission, even
-- before isolation. Keep delivery history for archive. Purge is explicit.
-- No callable public cleanup endpoint. Only triggers below can invoke this.
CREATE FUNCTION public.mkm_notify_retire_equipment(p_equipment bigint,p_purge boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE n_outbox integer; n_digest integer; n_scope integer; n_inbox integer; n_ledger integer; n_markers integer;
BEGIN
 IF p_equipment IS NULL OR p_equipment<=0 OR p_purge IS NULL THEN RAISE EXCEPTION 'Invalid notification lifecycle'; END IF;
 -- Serialize with transition publisher. Fail/rollback rather than lose
 -- cleanup if a conflicting transaction holds rows. No provider I/O.
 PERFORM pg_advisory_xact_lock(hashtextextended('mkm:notification:publisher:v1',0));
 -- Cancel whole affected active digest, including mixed-equipment reports:
 -- a previously materialized report must not disclose a removed device.
 -- Include all scoped recipients, historical ledger and snapshot groups.
 UPDATE public.notification_digest_runs d SET status='cancelled',lease_token=NULL,lease_until=NULL,
 snapshot=NULL,updated_at=statement_timestamp()
 WHERE d.status IN ('pending','queued','leased') AND (
 EXISTS(SELECT 1 FROM public.notification_equipment_scope a WHERE a.recipient_id=d.recipient_id AND a.equipment_id=p_equipment)
 OR EXISTS(SELECT 1 FROM public.notification_email_digest_events l JOIN public.monitoring_events e ON e.id=l.event_id
 WHERE l.recipient_id=d.recipient_id AND e.equipment_id=p_equipment)
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.snapshot->'groups')='array'
 THEN d.snapshot->'groups' ELSE '[]'::jsonb END) g WHERE g->>'equipmentId'=p_equipment::text));
 GET DIAGNOSTICS n_digest=ROW_COUNT;
 UPDATE public.notification_outbox o SET status='cancelled',lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
 FROM public.monitoring_events e WHERE e.id=o.event_id AND e.equipment_id=p_equipment
 AND o.status IN ('queued','leased');
 GET DIAGNOSTICS n_outbox=ROW_COUNT;
 UPDATE public.notification_transition_inbox SET status='expired',processed_at=statement_timestamp()
 WHERE equipment_id=p_equipment AND status='pending';
 GET DIAGNOSTICS n_inbox=ROW_COUNT;
 DELETE FROM public.notification_equipment_scope WHERE equipment_id=p_equipment;
 GET DIAGNOSTICS n_scope=ROW_COUNT;
 DELETE FROM public.notification_email_digest_events l USING public.monitoring_events e
 WHERE e.id=l.event_id AND e.equipment_id=p_equipment;
 GET DIAGNOSTICS n_ledger=ROW_COUNT;
 DELETE FROM public.notification_email_recurrence_markers WHERE equipment_id=p_equipment;
 GET DIAGNOSTICS n_markers=ROW_COUNT;
 IF p_purge THEN
  -- Preserve only counts in audit, not event IDs or content. Explicit
  -- cleanup before the existing inventory cascade; no FK changes.
  UPDATE public.notification_digest_runs d SET snapshot=NULL
  WHERE d.snapshot IS NOT NULL AND d.status NOT IN ('pending','queued','leased')
   AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.snapshot->'groups')='array'
    THEN d.snapshot->'groups' ELSE '[]'::jsonb END) g WHERE g->>'equipmentId'=p_equipment::text);
  DELETE FROM public.notification_outbox o USING public.monitoring_events e
  WHERE e.id=o.event_id AND e.equipment_id=p_equipment;
  DELETE FROM public.notification_transition_inbox WHERE equipment_id=p_equipment;
 END IF;
 IF p_purge OR n_outbox+n_digest+n_scope+n_inbox+n_ledger+n_markers>0 THEN
  INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
  VALUES(CASE WHEN p_purge THEN 'notifications.equipment.purged' ELSE 'notifications.equipment.retired' END,
   'equipment',p_equipment,jsonb_build_object('cancelled_deliveries',n_outbox,'cancelled_digests',n_digest,
   'expired_transitions',n_inbox,'removed_scope',n_scope,'removed_ledger',n_ledger,'removed_markers',n_markers));
 END IF;
END
$fn$;

CREATE FUNCTION public.mkm_notify_decommission_enqueued()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 PERFORM public.mkm_notify_retire_equipment(NEW.original_equipment_id,false);
 RETURN NEW;
END
$fn$;
CREATE TRIGGER mkm_notify_decommission_enqueued AFTER INSERT ON public.provisioning_decommission
 FOR EACH ROW EXECUTE FUNCTION public.mkm_notify_decommission_enqueued();

-- AFTER the original BEFORE DELETE guard (alphabetical trigger ordering
-- is irrelevant: any rejection rolls back the entire statement).
CREATE FUNCTION public.mkm_notify_equipment_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 PERFORM public.mkm_notify_retire_equipment(OLD.id,true);
 RETURN OLD;
END
$fn$;
CREATE TRIGGER trg_notify_equipment_delete BEFORE DELETE ON public.equipments
 FOR EACH ROW EXECUTE FUNCTION public.mkm_notify_equipment_delete();

-- Never capture a new transition for an equipment already decommissioned.
-- Separate BEFORE INSERT guard on inbox, without changing monitor writes.
CREATE FUNCTION public.mkm_notify_retired_capture_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 IF EXISTS(SELECT 1 FROM public.provisioning_decommission WHERE original_equipment_id=NEW.equipment_id)
 THEN RETURN NULL; END IF;
 RETURN NEW;
END
$fn$;
CREATE TRIGGER mkm_notify_retired_capture_guard BEFORE INSERT ON public.notification_transition_inbox
 FOR EACH ROW EXECUTE FUNCTION public.mkm_notify_retired_capture_guard();
REVOKE ALL ON FUNCTION public.mkm_notify_retire_equipment(bigint,boolean),
 public.mkm_notify_decommission_enqueued(),public.mkm_notify_equipment_delete(),
 public.mkm_notify_retired_capture_guard() FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('051_notification_equipment_lifecycle.sql');
COMMIT;
