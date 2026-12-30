BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='056_notification_digest_materialization.sql') THEN RAISE EXCEPTION 'Migration 056 required'; END IF;
 IF current_database()='mikrotik_manager' AND (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner'))) THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
-- Bind both actor and live session; no global administrative listing.
CREATE FUNCTION public.mkm_notify_api_session(p_actor bigint,p_session bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT EXISTS(SELECT 1 FROM public.user_sessions s JOIN public.users u ON u.id=s.user_id AND u.is_active
 WHERE s.id=p_session AND s.user_id=p_actor AND s.revoked_at IS NULL AND s.expires_at>statement_timestamp())
$fn$;
CREATE FUNCTION public.mkm_notify_api_recipients(p_actor bigint,p_session bigint,p_after bigint,p_limit integer)
RETURNS TABLE(id text,channel text,status text,enabled boolean,created_at timestamptz,verified_at timestamptz,revoked_at timestamptz,proof_expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT r.id::text,r.channel,r.status,r.enabled,r.created_at,r.verified_at,r.revoked_at,
 CASE WHEN r.status='pending' AND p.consumed_at IS NULL THEN p.expires_at ELSE NULL END
 FROM public.notification_recipients r LEFT JOIN public.notification_recipient_proofs p ON p.recipient_id=r.id
 WHERE r.user_id=p_actor AND public.mkm_notify_api_session(p_actor,p_session)
 AND r.id>p_after AND p_limit BETWEEN 1 AND 101 ORDER BY r.id LIMIT LEAST(GREATEST(p_limit,0),101)
$fn$;
CREATE FUNCTION public.mkm_notify_api_preferences(p_actor bigint,p_session bigint,p_recipient bigint)
RETURNS TABLE(urgent_enabled boolean,digest_enabled boolean,send_empty boolean,local_time text,timezone text,next_due_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT COALESCE(p.urgent_enabled,false),COALESCE(p.digest_enabled,false),COALESCE(p.send_empty,false),
 COALESCE(to_char(p.local_time,'HH24:MI'),'18:00'),COALESCE(p.timezone,'America/Sao_Paulo'),p.next_due_at
 FROM public.notification_recipients r LEFT JOIN public.notification_email_preferences p ON p.recipient_id=r.id
 WHERE r.id=p_recipient AND r.user_id=p_actor AND r.channel='email' AND r.status<>'revoked'
 AND public.mkm_notify_api_session(p_actor,p_session)
$fn$;
CREATE FUNCTION public.mkm_notify_api_scope(p_actor bigint,p_session bigint,p_recipient bigint,p_after bigint,p_limit integer)
RETURNS TABLE(equipment_id text,name text,granted boolean,monitoring_enabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT e.id::text,e.name::text,a.equipment_id IS NOT NULL,COALESCE(s.enabled,false)
 FROM public.notification_recipients r CROSS JOIN public.equipments e
 LEFT JOIN public.monitoring_settings s ON s.equipment_id=e.id
 LEFT JOIN public.notification_equipment_scope a ON a.equipment_id=e.id AND a.recipient_id=p_recipient
 WHERE r.id=p_recipient AND r.user_id=p_actor AND r.status<>'revoked'
 AND public.mkm_notify_api_session(p_actor,p_session)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_decommission d WHERE d.original_equipment_id=e.id)
 AND e.id>p_after AND p_limit BETWEEN 1 AND 101 ORDER BY e.id LIMIT LEAST(GREATEST(p_limit,0),101)
$fn$;
CREATE FUNCTION public.mkm_notify_api_history(p_actor bigint,p_session bigint,p_recipient bigint,p_before bigint,p_limit integer)
RETURNS TABLE(id text,event_type text,event_action text,severity text,equipment_id text,status text,attempt_count integer,created_at timestamptz,delivered_at timestamptz,last_error_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT o.id::text,e.event_type::text,o.event_action,e.severity::text,e.equipment_id::text,o.status,o.attempt_count,o.created_at,o.delivered_at,o.last_error_code
 FROM public.notification_outbox o JOIN public.notification_recipients r ON r.id=o.recipient_id
 JOIN public.monitoring_events e ON e.id=o.event_id
 JOIN public.notification_equipment_scope a ON a.recipient_id=r.id AND a.equipment_id=e.equipment_id
 WHERE r.id=p_recipient AND r.user_id=p_actor AND public.mkm_notify_api_session(p_actor,p_session)
 AND r.status<>'revoked' AND a.granted_at<=o.created_at AND (p_before IS NULL OR o.id<p_before)
 AND p_limit BETWEEN 1 AND 101 ORDER BY o.id DESC LIMIT LEAST(GREATEST(p_limit,0),101)
$fn$;
CREATE FUNCTION public.mkm_notify_api_digest_history(p_actor bigint,p_session bigint,p_recipient bigint,p_before bigint,p_limit integer)
RETURNS TABLE(id text,status text,window_start timestamptz,window_end timestamptz,created_at timestamptz,delivered_at timestamptz,last_error_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT d.id::text,d.status,d.window_start,d.window_end,d.created_at,d.delivered_at,d.last_error_code
 FROM public.notification_digest_runs d JOIN public.notification_recipients r ON r.id=d.recipient_id
 WHERE r.id=p_recipient AND r.user_id=p_actor AND r.channel='email' AND r.status<>'revoked'
 AND public.mkm_notify_api_session(p_actor,p_session)
 AND (p_before IS NULL OR d.id<p_before) AND p_limit BETWEEN 1 AND 101
 ORDER BY d.id DESC LIMIT LEAST(GREATEST(p_limit,0),101)
$fn$;
REVOKE ALL ON FUNCTION public.mkm_notify_api_session(bigint,bigint),public.mkm_notify_api_recipients(bigint,bigint,bigint,integer),public.mkm_notify_api_preferences(bigint,bigint,bigint),public.mkm_notify_api_scope(bigint,bigint,bigint,bigint,integer),public.mkm_notify_api_history(bigint,bigint,bigint,bigint,integer),public.mkm_notify_api_digest_history(bigint,bigint,bigint,bigint,integer) FROM PUBLIC,mikrotik_manager;
GRANT EXECUTE ON FUNCTION public.mkm_notify_api_recipients(bigint,bigint,bigint,integer),public.mkm_notify_api_preferences(bigint,bigint,bigint),public.mkm_notify_api_scope(bigint,bigint,bigint,bigint,integer),public.mkm_notify_api_history(bigint,bigint,bigint,bigint,integer),public.mkm_notify_api_digest_history(bigint,bigint,bigint,bigint,integer) TO mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('057_notification_api_read_contracts.sql');
COMMIT;
