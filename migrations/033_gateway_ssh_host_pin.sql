BEGIN;
-- Public host identity for end-to-end SSH verification by the desktop.
-- Preserve existing role grants, ticket lifetime, actor and reservation locks.
-- A stale pin must be rejected by the SSH client, never accepted on first use.
CREATE OR REPLACE FUNCTION public.mkm_gateway_issue(p_actor bigint,p_sid bigint,p_equipment bigint,p_protocol text,p_hash bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE rid bigint; ts timestamptz; gid bigint; target jsonb; receipt jsonb;
BEGIN
 IF p_hash IS NULL OR octet_length(p_hash)<>32 OR p_protocol IS NULL
 OR p_protocol NOT IN ('winbox','ssh') OR NOT public.mkm_gateway_lock_actor(p_actor,p_sid) THEN RETURN NULL; END IF;
 SELECT provisioning_reservation_id INTO rid FROM public.equipments WHERE id=p_equipment;
 IF rid IS NULL THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(rid::text));
 IF NOT public.mkm_gateway_actor_allowed(p_actor,p_sid) THEN RETURN NULL; END IF;
 target:=public.mkm_gateway_target(p_equipment,rid,p_protocol);
 IF target IS NULL THEN RETURN NULL; END IF;
 -- SSH must provide a syntactically valid, previously verified host pin.
 -- No TOFU, username, password, private key or client-selected destination.
 IF p_protocol='ssh' AND (target->>'sshFingerprint' IS NULL
  OR target->>'sshFingerprint' !~ '^SHA256:[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$')
 THEN RETURN NULL; END IF;
 ts:=clock_timestamp();
 INSERT INTO public.gateway_sessions(actor_id,auth_session_id,equipment_id,reservation_id,protocol,ticket_hash,issued_at,ticket_expires_at)
 VALUES(p_actor,p_sid,p_equipment,rid,p_protocol,p_hash,ts,ts+interval '60 seconds') RETURNING id INTO gid;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 VALUES(p_actor,'gateway.ticket_issued','gateway_session',gid,jsonb_build_object('equipment_id',p_equipment::text,'reservation_id',rid::text,'protocol',p_protocol));
 receipt:=jsonb_build_object('id',gid::text,'expiresAt',ts+interval '60 seconds');
 IF p_protocol='ssh' THEN
  receipt:=receipt||jsonb_build_object('sshFingerprint',target->>'sshFingerprint');
 END IF;
 RETURN receipt;
END $$;
REVOKE ALL ON FUNCTION public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('033_gateway_ssh_host_pin.sql');
COMMIT;
