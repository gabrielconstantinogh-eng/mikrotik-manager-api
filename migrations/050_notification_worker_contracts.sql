BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='049_notification_equipment_scope.sql')
 THEN RAISE EXCEPTION 'Migration 049 required'; END IF;
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database
 WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner')))
 THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;

-- Fixed channel wrappers, no cross-channel recipient oracle.
CREATE FUNCTION public.mkm_notify_telegram_authorized(p_recipient bigint,p_equipment bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT EXISTS(SELECT 1 FROM public.notification_recipients WHERE id=p_recipient AND channel='telegram')
 AND public.mkm_notify_scope_authorized(p_recipient,p_equipment)
$fn$;
CREATE FUNCTION public.mkm_notify_email_authorized(p_recipient bigint,p_equipment bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT EXISTS(SELECT 1 FROM public.notification_recipients WHERE id=p_recipient AND channel='email')
 AND public.mkm_notify_scope_authorized(p_recipient,p_equipment)
$fn$;

-- Locks live until caller commits. Do not grant UPDATE on users or monitoring
-- settings merely to enable SELECT FOR SHARE. No credential projection here.
CREATE FUNCTION public.mkm_notify_lock_recipient(p_recipient bigint,p_channel text,p_skip boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE uid bigint;
BEGIN
 IF p_channel IS NULL OR p_channel NOT IN ('email','telegram') OR p_skip IS NULL
 THEN RAISE EXCEPTION 'Invalid lock request'; END IF;
 IF p_skip THEN
  SELECT r.user_id INTO uid FROM public.notification_recipients r
  JOIN public.users u ON u.id=r.user_id AND u.is_active
  WHERE r.id=p_recipient AND r.channel=p_channel AND r.status='verified' AND r.enabled
  FOR UPDATE OF r SKIP LOCKED FOR SHARE OF u SKIP LOCKED;
 ELSE
  SELECT r.user_id INTO uid FROM public.notification_recipients r
  JOIN public.users u ON u.id=r.user_id AND u.is_active
  WHERE r.id=p_recipient AND r.channel=p_channel AND r.status='verified' AND r.enabled
  FOR UPDATE OF r FOR SHARE OF u;
 END IF;
 RETURN FOUND;
END
$fn$;
CREATE FUNCTION public.mkm_notify_digest_lock(p_recipient bigint)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT public.mkm_notify_lock_recipient(p_recipient,'email',true)
$fn$;
CREATE FUNCTION public.mkm_notify_lock_event(p_event bigint)
RETURNS TABLE(id text,equipment_id text,interface_id text,event_type text,severity text,
 started_at timestamptz,resolved_at timestamptz,management_status text,last_check_at timestamptz,now_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT e.id::text,e.equipment_id::text,e.interface_id::text,e.event_type::text,e.severity::text,
 e.started_at,e.resolved_at,s.status::text,s.last_check_at,statement_timestamp()
 FROM public.monitoring_events e JOIN public.monitoring_settings s ON s.equipment_id=e.equipment_id AND s.enabled
 WHERE e.id=p_event FOR SHARE OF e,s
$fn$;

-- Narrow Telegram proof contract: JS authenticates the encrypted chat,
-- then passes only the hash to the database. No direct proof UPDATE grants.
CREATE FUNCTION public.mkm_notify_poll_lock(p_recipient bigint)
RETURNS TABLE(user_id text,destination_ciphertext bytea,destination_nonce bytea,destination_tag bytea)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT r.user_id::text,r.destination_ciphertext,r.destination_nonce,r.destination_tag
 FROM public.notification_recipients r JOIN public.users u ON u.id=r.user_id AND u.is_active
 WHERE r.id=p_recipient AND r.channel='telegram' AND r.status='pending'
 FOR UPDATE OF r FOR SHARE OF u
$fn$;
CREATE FUNCTION public.mkm_notify_poll_confirm(p_recipient bigint,p_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE p record;
BEGIN
 IF p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.mkm_notify_poll_lock(p_recipient)) THEN RETURN false; END IF;
 SELECT challenge_hash,failed_attempts,expires_at,consumed_at INTO p
 FROM public.notification_recipient_proofs WHERE recipient_id=p_recipient FOR UPDATE;
 IF NOT FOUND OR p.consumed_at IS NOT NULL OR p.expires_at<=clock_timestamp() OR p.failed_attempts>=5
 THEN RETURN false; END IF;
 IF p.challenge_hash<>p_hash THEN
  UPDATE public.notification_recipient_proofs SET failed_attempts=LEAST(5,failed_attempts+1) WHERE recipient_id=p_recipient;
  RETURN false;
 END IF;
 UPDATE public.notification_recipient_proofs SET consumed_at=clock_timestamp()
 WHERE recipient_id=p_recipient AND expires_at>clock_timestamp();
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE public.notification_recipients SET status='verified',verified_at=clock_timestamp(),
 enabled=false,updated_at=clock_timestamp() WHERE id=p_recipient AND channel='telegram' AND status='pending';
 IF NOT FOUND THEN RAISE EXCEPTION 'Proof conflict'; END IF;
 INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
 VALUES('notifications.recipient.verified','notification_recipient',p_recipient,'{}'::jsonb);
 RETURN true;
END
$fn$;
-- Restricted publisher insertion: verify captured transition and current
-- authorization again. No arbitrary destination or caller-chosen expiry.
CREATE FUNCTION public.mkm_notify_publish_intent(p_event bigint,p_action text,p_channel text,p_recipient bigint,p_key text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE t record; job text;
BEGIN
 IF p_key IS NULL OR p_key !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid intent key'; END IF;
 SELECT * INTO t FROM public.notification_transition_inbox WHERE event_id=p_event
 AND event_action=p_action AND status='pending' AND effective_at BETWEEN statement_timestamp()-interval '5 minutes' AND statement_timestamp()
 FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF NOT public.mkm_notify_lock_recipient(p_recipient,p_channel,false) THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.mkm_notify_scope_recipients(t.equipment_id,t.captured_at,101) r
 WHERE r.id=p_recipient::text AND r.channel=p_channel) THEN RETURN NULL; END IF;
 IF p_channel='email' AND NOT EXISTS(SELECT 1 FROM public.notification_email_preferences
 WHERE recipient_id=p_recipient AND urgent_enabled FOR SHARE) THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.monitoring_events e WHERE e.id=p_event
 AND ((p_action='opened' AND e.resolved_at IS NULL) OR (p_action IN ('resolved','occurred') AND e.resolved_at IS NOT NULL))
 FOR SHARE) THEN RETURN NULL; END IF;
 INSERT INTO public.notification_outbox(event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
 VALUES(p_event,p_action,p_channel,p_recipient::text,p_key,statement_timestamp()+interval '1 day')
 ON CONFLICT DO NOTHING RETURNING id::text INTO job;
 RETURN job;
END
$fn$;
REVOKE ALL ON FUNCTION public.mkm_notify_telegram_authorized(bigint,bigint),public.mkm_notify_email_authorized(bigint,bigint),
 public.mkm_notify_lock_recipient(bigint,text,boolean),public.mkm_notify_digest_lock(bigint),
 public.mkm_notify_lock_event(bigint),public.mkm_notify_poll_lock(bigint),public.mkm_notify_poll_confirm(bigint,text),
 public.mkm_notify_publish_intent(bigint,text,text,bigint,text) FROM PUBLIC,mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('050_notification_worker_contracts.sql');
COMMIT;
