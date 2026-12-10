BEGIN;
-- Revocation and actual socket closure are intentionally independent.
ALTER TABLE public.gateway_sessions ADD COLUMN revoked_at timestamptz;
CREATE INDEX gateway_sessions_open_actor_idx ON public.gateway_sessions(actor_id,auth_session_id) WHERE ended_at IS NULL;

-- Acquire row locks before reservation/ticket locks. A concurrent disable,
-- deletion or logout must either precede issue/claim or revoke its result.
CREATE FUNCTION public.mkm_gateway_lock_actor(p_actor bigint,p_sid bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $lock$
BEGIN
 PERFORM 1 FROM public.users WHERE id=p_actor AND is_active FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public.user_sessions WHERE id=p_sid AND user_id=p_actor
  AND revoked_at IS NULL AND expires_at>clock_timestamp() FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public.gateway_operators WHERE user_id=p_actor AND enabled FOR SHARE;
 RETURN FOUND;
END $lock$;
REVOKE ALL ON FUNCTION public.mkm_gateway_lock_actor(bigint,bigint) FROM PUBLIC;

CREATE FUNCTION public.mkm_gateway_revoke_actor(p_actor bigint,p_sid bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $revoke$
BEGIN
 WITH affected AS (
 UPDATE public.gateway_sessions
 SET revoked_at=clock_timestamp(),
     ticket_hash=NULL,
     ended_at=CASE WHEN claimed_at IS NULL THEN clock_timestamp() ELSE NULL END,
     end_reason=CASE WHEN claimed_at IS NULL THEN 'revoked' ELSE NULL END
 WHERE actor_id=p_actor AND (p_sid IS NULL OR auth_session_id=p_sid)
 AND ended_at IS NULL AND revoked_at IS NULL
 RETURNING id,actor_id,reservation_id,claimed_at
 )
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 SELECT u.id,CASE WHEN a.claimed_at IS NULL THEN 'gateway.session_ended' ELSE 'gateway.session_revoked' END,
 'gateway_session',a.id,jsonb_build_object('reason','revoked','reservation_id',a.reservation_id::text)
 FROM affected a LEFT JOIN public.users u ON u.id=a.actor_id;
END $revoke$;
REVOKE ALL ON FUNCTION public.mkm_gateway_revoke_actor(bigint,bigint) FROM PUBLIC;

CREATE FUNCTION public.mkm_gateway_actor_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $trigger$
BEGIN
 IF TG_TABLE_NAME='gateway_operators' THEN
  IF TG_OP='DELETE' THEN PERFORM public.mkm_gateway_revoke_actor(OLD.user_id,NULL);
  ELSIF NOT NEW.enabled OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
   PERFORM public.mkm_gateway_revoke_actor(OLD.user_id,NULL);
  END IF;
 ELSIF TG_TABLE_NAME='users' THEN
  IF TG_OP='DELETE' THEN PERFORM public.mkm_gateway_revoke_actor(OLD.id,NULL);
  ELSIF NOT NEW.is_active THEN PERFORM public.mkm_gateway_revoke_actor(OLD.id,NULL);
  END IF;
 ELSIF TG_TABLE_NAME='user_sessions' THEN
  IF TG_OP='DELETE' THEN PERFORM public.mkm_gateway_revoke_actor(OLD.user_id,OLD.id);
  ELSIF NEW.revoked_at IS NOT NULL OR OLD.revoked_at IS NOT NULL
   OR OLD.expires_at<=clock_timestamp() OR NEW.expires_at<=clock_timestamp()
   OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
   PERFORM public.mkm_gateway_revoke_actor(OLD.user_id,OLD.id);
  END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $trigger$;
REVOKE ALL ON FUNCTION public.mkm_gateway_actor_change() FROM PUBLIC;
CREATE TRIGGER trg_gateway_revoke_operator AFTER UPDATE OF enabled,user_id OR DELETE ON public.gateway_operators
 FOR EACH ROW EXECUTE FUNCTION public.mkm_gateway_actor_change();
CREATE TRIGGER trg_gateway_revoke_user AFTER UPDATE OF is_active OR DELETE ON public.users
 FOR EACH ROW EXECUTE FUNCTION public.mkm_gateway_actor_change();
CREATE TRIGGER trg_gateway_revoke_auth_session AFTER UPDATE OF revoked_at,expires_at,user_id OR DELETE ON public.user_sessions
 FOR EACH ROW EXECUTE FUNCTION public.mkm_gateway_actor_change();

CREATE OR REPLACE FUNCTION public.mkm_gateway_issue(p_actor bigint,p_sid bigint,p_equipment bigint,p_protocol text,p_hash bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE rid bigint; ts timestamptz; gid bigint;
BEGIN
 IF p_hash IS NULL OR octet_length(p_hash)<>32 OR p_protocol IS NULL
 OR p_protocol NOT IN ('winbox','ssh') OR NOT public.mkm_gateway_lock_actor(p_actor,p_sid) THEN RETURN NULL; END IF;
 SELECT provisioning_reservation_id INTO rid FROM public.equipments WHERE id=p_equipment;
 IF rid IS NULL THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(rid::text));
 IF NOT public.mkm_gateway_actor_allowed(p_actor,p_sid)
 OR public.mkm_gateway_target(p_equipment,rid,p_protocol) IS NULL THEN RETURN NULL; END IF;
 ts:=clock_timestamp();
 INSERT INTO public.gateway_sessions(actor_id,auth_session_id,equipment_id,reservation_id,protocol,ticket_hash,issued_at,ticket_expires_at)
 VALUES(p_actor,p_sid,p_equipment,rid,p_protocol,p_hash,ts,ts+interval '60 seconds') RETURNING id INTO gid;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 VALUES(p_actor,'gateway.ticket_issued','gateway_session',gid,jsonb_build_object('equipment_id',p_equipment::text,'reservation_id',rid::text,'protocol',p_protocol));
 RETURN jsonb_build_object('id',gid::text,'expiresAt',ts+interval '60 seconds');
END $$;
CREATE OR REPLACE FUNCTION public.mkm_gateway_claim(p_actor bigint,p_sid bigint,p_hash bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE rid bigint; g public.gateway_sessions%ROWTYPE; target jsonb; ts timestamptz;
BEGIN
 IF p_hash IS NULL OR octet_length(p_hash)<>32 OR NOT public.mkm_gateway_lock_actor(p_actor,p_sid) THEN RETURN NULL; END IF;
 SELECT reservation_id INTO rid FROM public.gateway_sessions WHERE ticket_hash=p_hash AND actor_id=p_actor AND auth_session_id=p_sid;
 IF rid IS NULL THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(rid::text));
 SELECT * INTO g FROM public.gateway_sessions WHERE ticket_hash=p_hash AND actor_id=p_actor AND auth_session_id=p_sid FOR UPDATE;
 IF NOT FOUND OR g.ended_at IS NOT NULL OR g.revoked_at IS NOT NULL OR g.claimed_at IS NOT NULL
 OR g.ticket_expires_at<=clock_timestamp() OR NOT public.mkm_gateway_actor_allowed(p_actor,p_sid) THEN RETURN NULL; END IF;
 target:=public.mkm_gateway_target(g.equipment_id,g.reservation_id,g.protocol);
 IF target IS NULL THEN RETURN NULL; END IF;
 ts:=clock_timestamp();
 UPDATE public.gateway_sessions SET ticket_hash=NULL,claimed_at=ts,deadline_at=ts+interval '8 hours' WHERE id=g.id;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 VALUES(p_actor,'gateway.ticket_claimed','gateway_session',g.id,jsonb_build_object('reservation_id',rid::text,'protocol',g.protocol));
 RETURN target||jsonb_build_object('id',g.id::text,'deadlineAt',ts+interval '8 hours');
END $$;
CREATE OR REPLACE FUNCTION public.mkm_gateway_live(p_id bigint)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $live$
 SELECT EXISTS(SELECT 1 FROM public.gateway_sessions g WHERE g.id=p_id
 AND g.claimed_at IS NOT NULL AND g.ended_at IS NULL AND g.revoked_at IS NULL
 AND g.deadline_at>clock_timestamp()
 AND public.mkm_gateway_actor_allowed(g.actor_id,g.auth_session_id)
 AND public.mkm_gateway_target(g.equipment_id,g.reservation_id,g.protocol) IS NOT NULL)
$live$;
REVOKE ALL ON FUNCTION public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea),public.mkm_gateway_claim(bigint,bigint,bytea),public.mkm_gateway_live(bigint) FROM PUBLIC;

-- A new singleton broker instance must not start over outstanding claims.
-- This does not itself prove that an old process is gone.
CREATE FUNCTION public.mkm_gateway_start_allowed()
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $start$
 SELECT NOT EXISTS(SELECT 1 FROM public.gateway_sessions WHERE claimed_at IS NOT NULL AND ended_at IS NULL)
$start$;
REVOKE ALL ON FUNCTION public.mkm_gateway_start_allowed() FROM PUBLIC;

-- OFFLINE DBA procedure only. Linux socket/service/cgroup closure MUST be
-- independently verified by the trusted operator before using this function.
-- NOLOGIN + no backend are additional barriers, not proof of socket closure.
-- Never grant to API, broker or any automation.
CREATE FUNCTION public.mkm_gateway_recover_offline(p_ids bigint[],p_confirmation text)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,public SET lock_timeout='5s' AS $recover$
DECLARE n integer; expected integer;
BEGIN
 IF p_confirmation IS DISTINCT FROM 'BROKER_STOPPED_SOCKETS_CLOSED'
 OR p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 64
 OR EXISTS(SELECT 1 FROM unnest(p_ids) x WHERE x IS NULL OR x<1)
 THEN RAISE EXCEPTION 'Invalid recovery request'; END IF;
 SELECT count(DISTINCT x) INTO expected FROM unnest(p_ids) x;
 IF expected<>cardinality(p_ids) THEN RAISE EXCEPTION 'Duplicate recovery ID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mkm_gateway_transport' AND NOT rolcanlogin)
 OR EXISTS(SELECT 1 FROM pg_stat_activity WHERE usename='mkm_gateway_transport')
 OR EXISTS(SELECT 1 FROM pg_prepared_xacts WHERE owner='mkm_gateway_transport')
 OR EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid
           WHERE r.rolname='mkm_gateway_transport')
 THEN RAISE EXCEPTION 'Transport database role not offline'; END IF;
 LOCK TABLE public.gateway_sessions IN SHARE ROW EXCLUSIVE MODE;
 IF (SELECT count(*) FROM public.gateway_sessions WHERE id=ANY(p_ids)
 AND claimed_at IS NOT NULL AND ended_at IS NULL)<>expected THEN
  RAISE EXCEPTION 'Recovery requires exact outstanding claimed sessions';
 END IF;
 WITH recovered AS (
 UPDATE public.gateway_sessions SET ticket_hash=NULL,ended_at=clock_timestamp(),end_reason='shutdown'
 WHERE id=ANY(p_ids) AND claimed_at IS NOT NULL AND ended_at IS NULL
 RETURNING id,reservation_id,actor_id
 )
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 SELECT u.id,'gateway.session_recovered','gateway_session',r.id,
 jsonb_build_object('reservation_id',r.reservation_id::text,'method','offline_dba','database_actor',session_user)
 FROM recovered r LEFT JOIN public.users u ON u.id=r.actor_id;
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n;
END $recover$;
REVOKE ALL ON FUNCTION public.mkm_gateway_recover_offline(bigint[],text) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('032_gateway_revocation_recovery.sql');
COMMIT;
