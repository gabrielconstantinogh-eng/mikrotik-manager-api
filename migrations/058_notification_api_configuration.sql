BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='057_notification_api_read_contracts.sql') THEN RAISE EXCEPTION 'Migration 057 required'; END IF;
 IF current_database()='mikrotik_manager' AND (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner'))) THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
-- Serialize mutations on the same recipient as the workers. Recheck
-- session and ownership after taking the lock. No caller-supplied user
-- identity from HTTP bodies. Shared DB login is a trusted API boundary.
CREATE FUNCTION public.mkm_notify_api_lock(p_actor bigint,p_session bigint,p_recipient bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
 IF NOT public.mkm_notify_api_session(p_actor,p_session) THEN RETURN false; END IF;
 PERFORM 1 FROM public.notification_recipients r WHERE r.id=p_recipient AND r.user_id=p_actor FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public.user_sessions s JOIN public.users u ON u.id=s.user_id AND u.is_active
 WHERE s.id=p_session AND s.user_id=p_actor AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
 FOR SHARE OF s,u;
 RETURN FOUND;
END
$fn$;
CREATE FUNCTION public.mkm_notify_api_state(p_actor bigint,p_session bigint,p_recipient bigint,p_operation text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE r record;
BEGIN
 IF p_operation IS NULL OR p_operation NOT IN ('enable','disable','revoke') THEN RETURN 'invalid'; END IF;
 IF NOT public.mkm_notify_api_lock(p_actor,p_session,p_recipient) THEN RETURN 'unavailable'; END IF;
 SELECT status,enabled INTO r FROM public.notification_recipients WHERE id=p_recipient;
 IF r.status='revoked' THEN RETURN CASE WHEN p_operation='revoke' THEN 'unchanged' ELSE 'unavailable' END; END IF;
 IF p_operation<>'revoke' AND r.status<>'verified' THEN RETURN 'unavailable'; END IF;
 IF p_operation<>'revoke' AND r.enabled=(p_operation='enable') THEN RETURN 'unchanged'; END IF;
 UPDATE public.notification_recipients SET enabled=(p_operation='enable'),
 status=CASE WHEN p_operation='revoke' THEN 'revoked' ELSE status END,
 revoked_at=CASE WHEN p_operation='revoke' THEN clock_timestamp() ELSE revoked_at END,
 updated_at=clock_timestamp() WHERE id=p_recipient;
 IF p_operation<>'enable' THEN
  UPDATE public.notification_outbox SET status='cancelled',lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
  WHERE recipient_id=p_recipient AND status IN ('queued','leased');
  UPDATE public.notification_digest_runs SET status='cancelled',snapshot=NULL,lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
  WHERE recipient_id=p_recipient AND status IN ('pending','queued','leased');
 END IF;
 IF p_operation='revoke' THEN
  DELETE FROM public.notification_recipient_proofs WHERE recipient_id=p_recipient;
  DELETE FROM public.notification_equipment_scope WHERE recipient_id=p_recipient;
 END IF;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 VALUES(p_actor,'notifications.recipient.'||p_operation,'notification_recipient',p_recipient,'{}'::jsonb);
 RETURN 'updated';
END
$fn$;
CREATE FUNCTION public.mkm_notify_api_set_scope(p_actor bigint,p_session bigint,p_recipient bigint,p_equipment bigint,p_grant boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE n integer;
BEGIN
 IF p_grant IS NULL THEN RETURN 'invalid'; END IF;
 IF NOT public.mkm_notify_api_lock(p_actor,p_session,p_recipient) THEN RETURN 'unavailable'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.notification_recipients WHERE id=p_recipient AND status='verified') THEN RETURN 'unavailable'; END IF;
 IF p_grant THEN
  -- Current MKM equipment catalog is shared by authenticated technicians.
  -- Do not grant retired or disabled-monitoring equipment.
  PERFORM 1 FROM public.equipments e JOIN public.monitoring_settings s ON s.equipment_id=e.id AND s.enabled
  WHERE e.id=p_equipment AND NOT EXISTS(SELECT 1 FROM public.provisioning_decommission d WHERE d.original_equipment_id=e.id)
  FOR SHARE OF e,s;
  IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  IF EXISTS(SELECT 1 FROM public.notification_equipment_scope WHERE recipient_id=p_recipient AND equipment_id=p_equipment) THEN RETURN 'unchanged'; END IF;
  -- Serialize fanout bound per equipment, including concurrent API grants.
  PERFORM pg_advisory_xact_lock(hashtextextended('mkm:notify:scope:'||p_equipment::text,0));
  IF (SELECT count(*) FROM public.notification_equipment_scope WHERE equipment_id=p_equipment)>=100
  OR (SELECT count(*) FROM public.notification_equipment_scope WHERE recipient_id=p_recipient)>=10000 THEN RETURN 'limit'; END IF;
  INSERT INTO public.notification_equipment_scope(recipient_id,equipment_id) VALUES(p_recipient,p_equipment) ON CONFLICT DO NOTHING;
 ELSE
  DELETE FROM public.notification_equipment_scope WHERE recipient_id=p_recipient AND equipment_id=p_equipment;
 END IF;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n=0 THEN RETURN 'unchanged'; END IF;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 VALUES(p_actor,CASE WHEN p_grant THEN 'notifications.scope.granted' ELSE 'notifications.scope.removed' END,
 'notification_recipient',p_recipient,jsonb_build_object('equipment_id',p_equipment::text));
 RETURN 'updated';
END
$fn$;
CREATE FUNCTION public.mkm_notify_api_set_preferences(p_actor bigint,p_session bigint,p_recipient bigint,p_urgent boolean,p_digest boolean,p_empty boolean,p_time text,p_zone text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE old record; boundary record; start_at timestamptz; due_at timestamptz; local_day date; reset_cursor boolean;
BEGIN
 IF p_urgent IS NULL OR p_digest IS NULL OR p_empty IS DISTINCT FROM false OR p_time IS NULL
 OR p_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR p_zone IS NULL OR length(p_zone)>100
 OR NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=p_zone) THEN RETURN 'invalid'; END IF;
 IF NOT public.mkm_notify_api_lock(p_actor,p_session,p_recipient) THEN RETURN 'unavailable'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.notification_recipients WHERE id=p_recipient AND channel='email' AND status='verified' AND enabled) THEN RETURN 'unavailable'; END IF;
 SELECT * INTO old FROM public.notification_email_preferences WHERE recipient_id=p_recipient FOR UPDATE;
 reset_cursor:=p_digest AND (NOT FOUND OR NOT old.digest_enabled OR old.local_time<>p_time::time OR old.timezone<>p_zone);
 IF FOUND AND old.urgent_enabled=p_urgent AND old.digest_enabled=p_digest AND old.send_empty=p_empty AND old.local_time=p_time::time AND old.timezone=p_zone THEN RETURN 'unchanged'; END IF;
 IF p_digest THEN
  IF reset_cursor THEN
   start_at:=clock_timestamp();
   SELECT * INTO boundary FROM public.mkm_next_digest_boundary(start_at,p_zone,p_time::time);
   IF NOT FOUND OR boundary.due_at<=start_at OR boundary.due_at-start_at>interval '26 hours' THEN RETURN 'invalid'; END IF;
   due_at:=boundary.due_at;local_day:=boundary.local_date;
  ELSE
   start_at:=old.window_start_at;due_at:=old.next_due_at;local_day:=old.next_local_date;
  END IF;
 END IF;
 INSERT INTO public.notification_email_preferences(recipient_id,urgent_enabled,digest_enabled,send_empty,local_time,timezone,window_start_at,next_due_at,next_local_date)
 VALUES(p_recipient,p_urgent,p_digest,false,p_time::time,p_zone,start_at,due_at,local_day)
 ON CONFLICT(recipient_id) DO UPDATE SET urgent_enabled=EXCLUDED.urgent_enabled,digest_enabled=EXCLUDED.digest_enabled,
 send_empty=false,local_time=EXCLUDED.local_time,timezone=EXCLUDED.timezone,window_start_at=EXCLUDED.window_start_at,
 next_due_at=EXCLUDED.next_due_at,next_local_date=EXCLUDED.next_local_date,updated_at=statement_timestamp();
 IF reset_cursor OR NOT p_digest THEN
  UPDATE public.notification_digest_runs SET status='cancelled',snapshot=NULL,lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
  WHERE recipient_id=p_recipient AND status IN ('pending','queued','leased');
 END IF;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 VALUES(p_actor,'notifications.email.preferences_updated','notification_recipient',p_recipient,'{}'::jsonb);
 RETURN 'updated';
END
$fn$;
REVOKE ALL ON FUNCTION public.mkm_notify_api_lock(bigint,bigint,bigint),public.mkm_notify_api_state(bigint,bigint,bigint,text),public.mkm_notify_api_set_scope(bigint,bigint,bigint,bigint,boolean),public.mkm_notify_api_set_preferences(bigint,bigint,bigint,boolean,boolean,boolean,text,text) FROM PUBLIC,mikrotik_manager;
GRANT EXECUTE ON FUNCTION public.mkm_notify_api_state(bigint,bigint,bigint,text),public.mkm_notify_api_set_scope(bigint,bigint,bigint,bigint,boolean),public.mkm_notify_api_set_preferences(bigint,bigint,bigint,boolean,boolean,boolean,text,text) TO mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('058_notification_api_configuration.sql');
COMMIT;
