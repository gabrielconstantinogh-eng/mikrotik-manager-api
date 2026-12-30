BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;
DO $guard$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='058_notification_api_configuration.sql') THEN RAISE EXCEPTION 'Migration 058 required'; END IF;
 IF current_database()='mikrotik_manager' AND (current_user<>'mkm_primary_owner' OR NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner'))) THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
END $guard$;
-- Only dedicated enrollment broker may prepare a proof. Secret challenge
-- remains in broker memory; DB receives digest and sealed destination.
CREATE FUNCTION public.mkm_notify_enrollment_prepare(p_actor bigint,p_session bigint,p_channel text,p_lookup text,p_cipher bytea,p_nonce bytea,p_tag bytea,p_hash text,p_renew bigint DEFAULT NULL)
RETURNS TABLE(status text,recipient_id text,retry_after_seconds integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE r record; rid bigint; budget record; at_time timestamptz;
BEGIN
 IF p_channel IS NULL OR p_channel NOT IN ('email','telegram') OR p_lookup IS NULL OR p_lookup !~ '^[a-f0-9]{64}$'
 OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR p_cipher IS NULL OR octet_length(p_cipher) NOT BETWEEN 1 AND 320
 OR p_nonce IS NULL OR octet_length(p_nonce)<>12 OR p_tag IS NULL OR octet_length(p_tag)<>16 THEN
 RETURN QUERY SELECT 'invalid'::text,NULL::text,0; RETURN; END IF;
 IF NOT public.mkm_notify_api_session(p_actor,p_session) THEN RETURN QUERY SELECT 'unavailable'::text,NULL::text,0; RETURN; END IF;
 -- Serialize new enrollment by actor without changing the users table.
 PERFORM pg_advisory_xact_lock(hashtextextended('mkm:notify:enrollment:'||p_actor::text,0));
 IF p_renew IS NOT NULL THEN
  IF NOT public.mkm_notify_api_lock(p_actor,p_session,p_renew) THEN RETURN QUERY SELECT 'unavailable'::text,NULL::text,0; RETURN; END IF;
  SELECT nr.* INTO r FROM public.notification_recipients nr WHERE nr.id=p_renew AND nr.channel=p_channel AND nr.status='pending' AND nr.destination_lookup=p_lookup;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.notification_recipient_proofs p WHERE p.recipient_id=p_renew AND p.consumed_at IS NULL AND p.expires_at<=clock_timestamp())
  THEN RETURN QUERY SELECT 'unavailable'::text,NULL::text,0; RETURN; END IF;
  rid:=p_renew;
 ELSE
  PERFORM 1 FROM public.user_sessions s JOIN public.users u ON u.id=s.user_id AND u.is_active
  WHERE s.id=p_session AND s.user_id=p_actor AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() FOR SHARE OF s,u;
  IF NOT FOUND THEN RETURN QUERY SELECT 'unavailable'::text,NULL::text,0; RETURN; END IF;
  IF EXISTS(SELECT 1 FROM public.notification_recipients nr WHERE nr.user_id=p_actor AND nr.channel=p_channel AND nr.destination_lookup=p_lookup)
  THEN RETURN QUERY SELECT 'already_registered'::text,NULL::text,0; RETURN; END IF;
  IF (SELECT count(*) FROM public.notification_recipients nr WHERE nr.user_id=p_actor AND nr.channel=p_channel AND nr.status<>'revoked')>=10
  THEN RETURN QUERY SELECT 'limit'::text,NULL::text,0; RETURN; END IF;
 END IF;
 SELECT * INTO budget FROM public.mkm_notification_reserve(p_channel,'challenge',p_actor::text,p_lookup);
 IF budget.allowed IS DISTINCT FROM true THEN RETURN QUERY SELECT 'rate_limited'::text,NULL::text,budget.retry_after_seconds; RETURN; END IF;
 at_time:=clock_timestamp();
 IF p_renew IS NULL THEN
  INSERT INTO public.notification_recipients(user_id,channel,destination_lookup,destination_ciphertext,destination_nonce,destination_tag)
  VALUES(p_actor,p_channel,p_lookup,p_cipher,p_nonce,p_tag) RETURNING id INTO rid;
  INSERT INTO public.notification_recipient_proofs(recipient_id,challenge_hash,created_at,expires_at)
  VALUES(rid,p_hash,at_time,at_time+interval '10 minutes');
 ELSE
  UPDATE public.notification_recipient_proofs p SET challenge_hash=p_hash,created_at=at_time,expires_at=at_time+interval '10 minutes',failed_attempts=0
  WHERE p.recipient_id=rid;
 END IF;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 VALUES(p_actor,CASE WHEN p_renew IS NULL THEN 'notifications.recipient.enrolled' ELSE 'notifications.recipient.proof_renewed' END,'notification_recipient',rid,'{}'::jsonb);
 RETURN QUERY SELECT 'pending'::text,rid::text,0;
END
$fn$;
CREATE FUNCTION public.mkm_notify_enrollment_destination(p_actor bigint,p_session bigint,p_recipient bigint,p_channel text)
RETURNS TABLE(destination_ciphertext bytea,destination_nonce bytea,destination_tag bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $fn$
 SELECT r.destination_ciphertext,r.destination_nonce,r.destination_tag FROM public.notification_recipients r JOIN public.notification_recipient_proofs p ON p.recipient_id=r.id
 WHERE r.id=p_recipient AND r.user_id=p_actor AND r.channel=p_channel AND r.status='pending'
 AND p.consumed_at IS NULL AND p.expires_at<=statement_timestamp() AND public.mkm_notify_api_session(p_actor,p_session)
$fn$;
-- Email confirmation receives only SHA256 of the user's out-of-band code.
-- Negative attempts commit, preserving both budgets. Telegram still uses
-- authenticated bot polling and chat binding, not this HTTP function.
CREATE FUNCTION public.mkm_notify_api_confirm_email(p_actor bigint,p_session bigint,p_recipient bigint,p_hash text)
RETURNS TABLE(status text,retry_after_seconds integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE proof record; budget record; at_time timestamptz;
BEGIN
 IF p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR NOT public.mkm_notify_api_lock(p_actor,p_session,p_recipient)
 THEN RETURN QUERY SELECT 'not_verifiable'::text,0; RETURN; END IF;
 SELECT * INTO budget FROM public.mkm_notification_reserve('email','confirm',p_actor::text,NULL);
 IF budget.allowed IS DISTINCT FROM true THEN RETURN QUERY SELECT 'rate_limited'::text,budget.retry_after_seconds; RETURN; END IF;
 SELECT p.* INTO proof FROM public.notification_recipient_proofs p JOIN public.notification_recipients r ON r.id=p.recipient_id
 WHERE r.id=p_recipient AND r.channel='email' AND r.status='pending' AND p.consumed_at IS NULL FOR UPDATE OF p;
 at_time:=clock_timestamp();
 IF NOT FOUND OR proof.expires_at<=at_time OR proof.failed_attempts>=5 THEN RETURN QUERY SELECT 'not_verifiable'::text,0; RETURN; END IF;
 IF proof.challenge_hash<>p_hash THEN
  UPDATE public.notification_recipient_proofs p SET failed_attempts=LEAST(5,p.failed_attempts+1) WHERE p.recipient_id=p_recipient;
  RETURN QUERY SELECT 'not_verifiable'::text,0; RETURN;
 END IF;
 UPDATE public.notification_recipient_proofs p SET consumed_at=at_time WHERE p.recipient_id=p_recipient;
 UPDATE public.notification_recipients nr SET status='verified',verified_at=at_time,enabled=false,updated_at=at_time WHERE nr.id=p_recipient;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 VALUES(p_actor,'notifications.recipient.verified','notification_recipient',p_recipient,'{}'::jsonb);
 RETURN QUERY SELECT 'verified'::text,0;
END
$fn$;
REVOKE ALL ON FUNCTION public.mkm_notify_enrollment_prepare(bigint,bigint,text,text,bytea,bytea,bytea,text,bigint),public.mkm_notify_enrollment_destination(bigint,bigint,bigint,text),public.mkm_notify_api_confirm_email(bigint,bigint,bigint,text) FROM PUBLIC,mikrotik_manager;
GRANT EXECUTE ON FUNCTION public.mkm_notify_api_confirm_email(bigint,bigint,bigint,text) TO mikrotik_manager;
INSERT INTO public.schema_migrations(version) VALUES('059_notification_enrollment_contracts.sql');
COMMIT;
