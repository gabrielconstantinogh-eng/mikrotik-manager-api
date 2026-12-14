BEGIN;
-- Select transport identity from the database, never from caller input.
CREATE OR REPLACE FUNCTION public.mkm_gateway_recover_offline(p_ids bigint[],p_confirmation text)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,public SET lock_timeout='5s' AS $recover$
DECLARE n integer; expected integer;
 transport_role name := CASE WHEN current_database()='mikrotik_manager' THEN 'mkm_primary_transport' ELSE 'mkm_gateway_transport' END;
BEGIN
 IF p_confirmation IS DISTINCT FROM 'BROKER_STOPPED_SOCKETS_CLOSED'
 OR p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 64
 OR EXISTS(SELECT 1 FROM unnest(p_ids) x WHERE x IS NULL OR x<1)
 THEN RAISE EXCEPTION 'Invalid recovery request'; END IF;
 SELECT count(DISTINCT x) INTO expected FROM unnest(p_ids) x;
 IF expected<>cardinality(p_ids) THEN RAISE EXCEPTION 'Duplicate recovery ID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=transport_role AND NOT rolcanlogin)
 OR EXISTS(SELECT 1 FROM pg_stat_activity WHERE usename=transport_role)
 OR EXISTS(SELECT 1 FROM pg_prepared_xacts WHERE owner=transport_role)
 OR EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid
           WHERE r.rolname=transport_role)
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
INSERT INTO public.schema_migrations(version) VALUES('036_gateway_recovery_profile.sql');
COMMIT;
