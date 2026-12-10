BEGIN;
-- Control plane only: no sockets, RouterOS users or transport are enabled.
-- Operator authorization is explicit and empty by default.
CREATE TABLE public.gateway_operators (
 user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE public.gateway_sessions (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor_id bigint NOT NULL,
 auth_session_id bigint NOT NULL,
 equipment_id bigint NOT NULL,
 reservation_id bigint NOT NULL REFERENCES public.provisioning_reservations(id) ON DELETE RESTRICT,
 protocol text NOT NULL CHECK(protocol IN ('winbox','ssh')),
 ticket_hash bytea UNIQUE CHECK(ticket_hash IS NULL OR octet_length(ticket_hash)=32),
 issued_at timestamptz NOT NULL,
 ticket_expires_at timestamptz NOT NULL,
 claimed_at timestamptz,
 deadline_at timestamptz,
 ended_at timestamptz,
 end_reason text CHECK(end_reason IN ('closed','revoked','expired','transport_error','idle','shutdown')),
 CHECK(ticket_expires_at=issued_at+interval '60 seconds'),
 CHECK((claimed_at IS NULL)=(deadline_at IS NULL)),
 CHECK(deadline_at IS NULL OR deadline_at=claimed_at+interval '8 hours'),
 CHECK((ended_at IS NULL)=(end_reason IS NULL)),
 CHECK((ticket_hash IS NOT NULL)=(claimed_at IS NULL AND ended_at IS NULL))
);
CREATE INDEX gateway_sessions_actor_idx ON public.gateway_sessions(actor_id,issued_at DESC);
CREATE INDEX gateway_sessions_live_idx ON public.gateway_sessions(reservation_id) WHERE ended_at IS NULL;
REVOKE ALL ON public.gateway_operators,public.gateway_sessions FROM PUBLIC;

-- IDs are historical receipts, not inventory FKs: purge and auth-session
-- deletion must not be blocked. Live authorization always joins current rows.
CREATE FUNCTION public.mkm_gateway_actor_allowed(p_actor bigint,p_sid bigint)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.user_sessions s JOIN public.users u ON u.id=s.user_id
 JOIN public.gateway_operators o ON o.user_id=u.id
 WHERE u.id=p_actor AND s.id=p_sid AND u.is_active AND o.enabled
 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp())
$$;
REVOKE ALL ON FUNCTION public.mkm_gateway_actor_allowed(bigint,bigint) FROM PUBLIC;

-- Derive the destination exclusively from the activated reservation.
-- SSH pin is public identity metadata, never a maintenance private key.
CREATE FUNCTION public.mkm_gateway_target(p_equipment bigint,p_reservation bigint,p_protocol text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('reservationId',r.id::text,'equipmentId',e.id::text,
 'host',host(r.address),'wgPublicKey',r.public_key,'protocol',p_protocol,
 'port',CASE WHEN p_protocol='ssh' THEN 22 ELSE 8291 END,
 'sshFingerprint',CASE WHEN p_protocol='ssh' THEN k.host_fingerprint ELSE NULL END)
 FROM public.equipments e
 JOIN public.provisioning_activations a ON a.equipment_id=e.id AND a.reservation_id=e.provisioning_reservation_id
 JOIN public.provisioning_reservations r ON r.id=a.reservation_id
 JOIN public.provisioning_address_pool p ON p.address=r.address
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
 LEFT JOIN public.provisioning_maintenance_ssh k ON k.reservation_id=r.id AND k.revoked_at IS NULL
 WHERE e.id=p_equipment AND r.id=p_reservation AND e.host=host(r.address)
 AND p_protocol IN ('winbox','ssh') AND r.state='key_received' AND p.enabled
 AND r.public_key IS NOT NULL AND w.desired_state='present'
 AND w.observed_state='installed' AND w.error_code IS NULL
 AND (p_protocol<>'ssh' OR k.host_fingerprint IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_decommission d WHERE d.reservation_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_lifecycle l WHERE l.reservation_id=r.id)
$$;
REVOKE ALL ON FUNCTION public.mkm_gateway_target(bigint,bigint,text) FROM PUBLIC;

-- Serialize against lifecycle operations by the same reservation lock.
-- Ticket is stored as SHA-256 digest only. No user-supplied host or port.
CREATE FUNCTION public.mkm_gateway_issue(p_actor bigint,p_sid bigint,p_equipment bigint,p_protocol text,p_hash bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE rid bigint; ts timestamptz; gid bigint;
BEGIN
 IF p_hash IS NULL OR octet_length(p_hash)<>32 OR p_protocol IS NULL
 OR p_protocol NOT IN ('winbox','ssh') OR NOT public.mkm_gateway_actor_allowed(p_actor,p_sid) THEN RETURN NULL; END IF;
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
REVOKE ALL ON FUNCTION public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea) FROM PUBLIC;

-- Only the dedicated transport role may redeem. The caller must also
-- supply the actor and auth-session identity obtained from verified auth.
-- Lock order: reservation before ticket row. Concurrent redemption is atomic.
CREATE FUNCTION public.mkm_gateway_claim(p_actor bigint,p_sid bigint,p_hash bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE rid bigint; g public.gateway_sessions%ROWTYPE; target jsonb; ts timestamptz;
BEGIN
 IF p_hash IS NULL OR octet_length(p_hash)<>32 OR NOT public.mkm_gateway_actor_allowed(p_actor,p_sid) THEN RETURN NULL; END IF;
 SELECT reservation_id INTO rid FROM public.gateway_sessions WHERE ticket_hash=p_hash AND actor_id=p_actor AND auth_session_id=p_sid;
 IF rid IS NULL THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(rid::text));
 SELECT * INTO g FROM public.gateway_sessions WHERE ticket_hash=p_hash AND actor_id=p_actor AND auth_session_id=p_sid FOR UPDATE;
 IF NOT FOUND OR g.ended_at IS NOT NULL OR g.claimed_at IS NOT NULL
 OR g.ticket_expires_at<=clock_timestamp() OR NOT public.mkm_gateway_actor_allowed(p_actor,p_sid) THEN RETURN NULL; END IF;
 target:=public.mkm_gateway_target(g.equipment_id,g.reservation_id,g.protocol);
 IF target IS NULL THEN RETURN NULL; END IF;
 ts:=clock_timestamp();
 UPDATE public.gateway_sessions SET ticket_hash=NULL,claimed_at=ts,deadline_at=ts+interval '8 hours' WHERE id=g.id;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 VALUES(p_actor,'gateway.ticket_claimed','gateway_session',g.id,jsonb_build_object('reservation_id',rid::text,'protocol',g.protocol));
 RETURN target||jsonb_build_object('id',g.id::text,'deadlineAt',ts+interval '8 hours');
END $$;
REVOKE ALL ON FUNCTION public.mkm_gateway_claim(bigint,bigint,bytea) FROM PUBLIC;

-- A positive result is a database decision, not kernel or socket evidence.
-- The future transport must revalidate on a bounded interval and close on
-- denial, DB failure, idle timeout or deadline; it must verify the actual peer.
CREATE FUNCTION public.mkm_gateway_live(p_id bigint)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.gateway_sessions g WHERE g.id=p_id
 AND g.claimed_at IS NOT NULL AND g.ended_at IS NULL AND g.deadline_at>clock_timestamp()
 AND public.mkm_gateway_actor_allowed(g.actor_id,g.auth_session_id)
 AND public.mkm_gateway_target(g.equipment_id,g.reservation_id,g.protocol) IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION public.mkm_gateway_live(bigint) FROM PUBLIC;

-- Idempotent transport receipt, not proof of socket closure.
CREATE FUNCTION public.mkm_gateway_end(p_id bigint,p_reason text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE g public.gateway_sessions%ROWTYPE;
BEGIN
 IF p_reason IS NULL OR p_reason NOT IN ('closed','revoked','expired','transport_error','idle','shutdown') THEN RETURN false; END IF;
 UPDATE public.gateway_sessions SET ticket_hash=NULL,ended_at=clock_timestamp(),end_reason=p_reason
 WHERE id=p_id AND ended_at IS NULL RETURNING * INTO g;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 VALUES((SELECT id FROM public.users WHERE id=g.actor_id),'gateway.session_ended','gateway_session',g.id,jsonb_build_object('reason',p_reason,'reservation_id',g.reservation_id::text));
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.mkm_gateway_end(bigint,text) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('030_administrative_gateway.sql');
COMMIT;
