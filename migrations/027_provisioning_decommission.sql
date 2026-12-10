BEGIN;
-- Retain activation/adoption receipts after erasing the inventory and telemetry.
ALTER TABLE public.provisioning_activations ALTER COLUMN equipment_id DROP NOT NULL;
ALTER TABLE public.provisioning_adoptions ALTER COLUMN equipment_id DROP NOT NULL;
CREATE TABLE public.provisioning_decommission (
 reservation_id bigint PRIMARY KEY REFERENCES public.provisioning_reservations(id) ON DELETE RESTRICT,
 original_equipment_id bigint NOT NULL,
 actor_id bigint NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
 mode text NOT NULL CHECK(mode IN ('archive','purge')),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','isolating','archived','purged')),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 last_attempt_at timestamptz,
 completed_at timestamptz,
 address_released boolean NOT NULL DEFAULT false,
 CHECK((status IN ('archived','purged'))=(completed_at IS NOT NULL)),
 CHECK(NOT address_released OR status='purged')
);
REVOKE ALL ON public.provisioning_decommission FROM PUBLIC;
-- Preserve the original prohibition on direct managed inventory deletion.
CREATE FUNCTION public.mkm_decommission_guard_delete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$ BEGIN
 IF OLD.provisioning_reservation_id IS NULL THEN RETURN OLD; END IF;
 IF current_user<>pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid='public.provisioning_decommission'::regclass)) THEN
  RAISE EXCEPTION 'Managed equipment requires decommission worker' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.provisioning_decommission j JOIN public.provisioning_lifecycle l ON l.reservation_id=j.reservation_id JOIN public.provisioning_reservations r ON r.id=j.reservation_id WHERE j.reservation_id=OLD.provisioning_reservation_id AND j.original_equipment_id=OLD.id AND j.mode='purge' AND j.status='isolating' AND l.isolated_at IS NOT NULL AND r.state='retired') THEN
  RAISE EXCEPTION 'Managed equipment requires confirmed purge' USING ERRCODE='23514';
 END IF;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.mkm_decommission_guard_delete() FROM PUBLIC;
CREATE TRIGGER trg_decommission_guard_delete BEFORE DELETE ON public.equipments FOR EACH ROW EXECUTE FUNCTION public.mkm_decommission_guard_delete();

-- API can submit only a bound, activated equipment. No direct mutation privilege.
CREATE FUNCTION public.mkm_decommission_enqueue(p_id bigint,p_actor bigint,p_mode text,p_confirmation text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE eid bigint; j public.provisioning_decommission%ROWTYPE;
BEGIN
 IF p_id IS NULL OR p_mode IS NULL OR p_mode NOT IN ('archive','purge') OR p_confirmation IS DISTINCT FROM (CASE WHEN p_mode='purge' THEN 'EXCLUIR ' ELSE 'ARQUIVAR ' END||p_id::text) OR NOT EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND is_active) THEN RETURN 'denied'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 SELECT * INTO j FROM public.provisioning_decommission WHERE reservation_id=p_id FOR UPDATE;
 IF FOUND THEN
  IF j.mode=p_mode THEN RETURN j.status; END IF;
  IF NOT (j.status='archived' AND p_mode='purge') THEN RETURN 'denied'; END IF;
 END IF;
 SELECT e.id INTO eid FROM public.equipments e JOIN public.provisioning_activations a ON a.equipment_id=e.id AND a.reservation_id=e.provisioning_reservation_id JOIN public.provisioning_reservations r ON r.id=a.reservation_id WHERE r.id=p_id AND r.state IN ('key_received','retired') FOR SHARE OF e,r;
 IF NOT FOUND THEN RETURN 'denied'; END IF;
 INSERT INTO public.provisioning_decommission(reservation_id,original_equipment_id,actor_id,mode) VALUES(p_id,eid,p_actor,p_mode)
 ON CONFLICT(reservation_id) DO UPDATE SET mode='purge',actor_id=p_actor,status='pending',requested_at=clock_timestamp(),last_attempt_at=NULL,completed_at=NULL WHERE provisioning_decommission.status='archived';
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details) VALUES(p_actor,'provisioning.decommission_enqueued','provisioning',p_id,jsonb_build_object('mode',p_mode,'equipment_id',eid::text));
 RETURN 'pending';
END $$;
REVOKE ALL ON FUNCTION public.mkm_decommission_enqueue(bigint,bigint,text,text) FROM PUBLIC;
CREATE FUNCTION public.mkm_decommission_status(p_id bigint) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',reservation_id::text,'mode',mode,'status',status,'address_released',address_released) FROM public.provisioning_decommission WHERE reservation_id=p_id
$$;
REVOKE ALL ON FUNCTION public.mkm_decommission_status(bigint) FROM PUBLIC;
-- Cleanup data are public keys/fingerprints only; deny until isolation is confirmed.
CREATE FUNCTION public.mkm_decommission_cleanup(p_id bigint) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',r.id::text,'public_key',r.public_key,'fingerprints',COALESCE((SELECT jsonb_agg(c.fingerprint_sha256::text ORDER BY c.id) FROM public.provisioning_certificates c WHERE c.reservation_id=r.id),'[]'::jsonb))
 FROM public.provisioning_reservations r JOIN public.provisioning_lifecycle l ON l.reservation_id=r.id
 WHERE r.id=p_id AND r.state='retired' AND l.isolated_at IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_certificates c WHERE c.reservation_id=r.id AND c.revoked_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_maintenance_ssh s WHERE s.reservation_id=r.id AND s.revoked_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_renewal_credentials c WHERE c.reservation_id=r.id AND c.revoked_at IS NULL)
$$;
REVOKE ALL ON FUNCTION public.mkm_decommission_cleanup(bigint) FROM PUBLIC;
-- Separate executor. No table access; bounded work, retries rotate by last attempt.
CREATE FUNCTION public.mkm_decommission_next() RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',j.reservation_id::text,'status',j.status,'public_key',r.public_key,'host',host(r.address)) FROM public.provisioning_decommission j JOIN public.provisioning_reservations r ON r.id=j.reservation_id WHERE j.status IN ('pending','isolating') ORDER BY j.last_attempt_at NULLS FIRST,j.requested_at,j.reservation_id LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.mkm_decommission_next() FROM PUBLIC;
-- Kernel attestation is trusted ONLY from the dedicated executor, in the same
-- transaction holding the agent lock, not from the public HTTP API.
CREATE FUNCTION public.mkm_decommission_step(p_id bigint,p_checked_at timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE j public.provisioning_decommission%ROWTYPE; r public.provisioning_reservations%ROWTYPE; l public.provisioning_lifecycle%ROWTYPE; outcome text; ts timestamptz; release_ip boolean;
BEGIN
 IF NOT pg_try_advisory_xact_lock(704007::bigint) THEN RETURN 'busy'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 SELECT * INTO j FROM public.provisioning_decommission WHERE reservation_id=p_id FOR UPDATE;
 IF NOT FOUND THEN RETURN 'denied'; END IF;
 IF j.status IN ('archived','purged') THEN RETURN j.status; END IF;
 UPDATE public.provisioning_decommission SET last_attempt_at=clock_timestamp() WHERE reservation_id=p_id;
 IF NOT pg_try_advisory_xact_lock(-j.original_equipment_id) THEN RETURN 'busy'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.users WHERE id=j.actor_id AND is_active) THEN RETURN 'denied'; END IF;
 IF j.status='pending' THEN
  outcome:=public.mkm_lifecycle_request(p_id,j.actor_id,'operator');
  IF outcome NOT IN ('requested','isolated') THEN RETURN outcome; END IF;
  UPDATE public.provisioning_decommission SET status='isolating' WHERE reservation_id=p_id;
  RETURN 'isolating';
 END IF;
 IF p_checked_at IS NULL OR p_checked_at>clock_timestamp() OR p_checked_at<clock_timestamp()-interval '30 seconds' THEN RETURN 'waiting'; END IF;
 outcome:=public.mkm_lifecycle_finalize(p_id,j.actor_id);
 IF outcome<>'isolated' THEN RETURN outcome; END IF;
 IF j.mode='archive' THEN
  UPDATE public.provisioning_decommission SET status='archived',completed_at=clock_timestamp() WHERE reservation_id=p_id;
  RETURN 'archived';
 END IF;
 -- Retention worker can create rollups from raw data. Serialize with it before erasure.
 IF NOT pg_try_advisory_xact_lock(704005::bigint) THEN RETURN 'busy'; END IF;
 LOCK TABLE public.equipments IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO r FROM public.provisioning_reservations WHERE id=p_id FOR UPDATE;
 SELECT * INTO l FROM public.provisioning_lifecycle WHERE reservation_id=p_id FOR UPDATE;
 IF r.state<>'retired' OR l.isolated_at IS NULL OR l.released_at IS NOT NULL OR p_checked_at<l.requested_at
 OR NOT EXISTS(SELECT 1 FROM public.provisioning_wireguard_peers WHERE reservation_id=p_id AND desired_state='absent' AND observed_state='absent' AND error_code IS NULL)
 OR EXISTS(SELECT 1 FROM public.provisioning_certificates WHERE reservation_id=p_id AND revoked_at IS NULL)
 OR EXISTS(SELECT 1 FROM public.provisioning_renewal_credentials WHERE reservation_id=p_id AND revoked_at IS NULL)
 OR EXISTS(SELECT 1 FROM public.provisioning_maintenance_ssh WHERE reservation_id=p_id AND revoked_at IS NULL)
 OR EXISTS(SELECT 1 FROM public.provisioning_bootstrap_credentials WHERE reservation_id=p_id)
 OR EXISTS(SELECT 1 FROM public.monitoring_settings WHERE equipment_id=j.original_equipment_id AND (enabled OR password_ciphertext IS NOT NULL))
 OR NOT EXISTS(SELECT 1 FROM public.equipments e JOIN public.provisioning_activations a ON a.equipment_id=e.id AND a.reservation_id=p_id WHERE e.id=j.original_equipment_id AND e.provisioning_reservation_id=p_id AND e.password_ciphertext IS NULL AND e.host=host(r.address))
 OR EXISTS(SELECT 1 FROM public.equipments WHERE id<>j.original_equipment_id AND trim(host)=host(r.address))
 OR EXISTS(SELECT 1 FROM public.provisioning_reservations WHERE id<>p_id AND address=r.address AND state IN ('reserved','key_received'))
 THEN RETURN 'denied'; END IF;
 PERFORM 1 FROM public.provisioning_address_pool WHERE address=r.address AND NOT enabled FOR UPDATE;
 IF NOT FOUND OR p_checked_at<clock_timestamp()-interval '30 seconds' THEN RETURN 'denied'; END IF;
 -- Cascades delete raw metrics, rollups, interfaces, peers, events, state, settings, latest.
 -- Detach receipts explicitly, retaining restrictive FKs for all ordinary deletes.
 UPDATE public.provisioning_activations SET equipment_id=NULL WHERE reservation_id=p_id AND equipment_id=j.original_equipment_id;
 UPDATE public.provisioning_adoptions SET equipment_id=NULL WHERE equipment_id=j.original_equipment_id;
 DELETE FROM public.equipments WHERE id=j.original_equipment_id AND provisioning_reservation_id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'purge target changed'; END IF;
 ts:=clock_timestamp(); release_ip:=l.pool_was_enabled;
 IF release_ip THEN
  UPDATE public.provisioning_lifecycle SET released_at=ts,released_by=j.actor_id WHERE reservation_id=p_id;
  UPDATE public.provisioning_address_pool SET enabled=true WHERE address=r.address;
 END IF;
 UPDATE public.provisioning_decommission SET status='purged',completed_at=ts,address_released=release_ip WHERE reservation_id=p_id;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details) VALUES(j.actor_id,'provisioning.decommission_purged','provisioning',p_id,jsonb_build_object('equipment_id',j.original_equipment_id::text,'address_released',release_ip));
 RETURN 'purged';
END $$;
REVOKE ALL ON FUNCTION public.mkm_decommission_step(bigint,timestamptz) FROM PUBLIC;
-- Expose only enrollment readiness, not private keys or credentials.
CREATE FUNCTION public.mkm_maintenance_readiness(p_id bigint) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM public.provisioning_activations a JOIN public.provisioning_reservations r ON r.id=a.reservation_id JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id WHERE a.reservation_id=p_id AND a.equipment_id IS NOT NULL AND r.state='key_received' AND w.desired_state='present') THEN 'not_active'
 WHEN EXISTS(SELECT 1 FROM public.provisioning_renewal_credentials c WHERE c.reservation_id=p_id AND c.auth_method='ssh' AND c.revoked_at IS NULL) AND public.mkm_maintenance_target(p_id) IS NOT NULL THEN 'ssh_enrolled' ELSE 'not_enrolled' END
$$;
REVOKE ALL ON FUNCTION public.mkm_maintenance_readiness(bigint) FROM PUBLIC;
-- One bounded, round-robin candidate per call for the existing SSH/verifier workers.
CREATE FUNCTION public.mkm_maintenance_schedule_ids(p_after bigint) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT r.id::text FROM public.provisioning_reservations r WHERE p_after>=0 AND public.mkm_maintenance_readiness(r.id)='ssh_enrolled'
 ORDER BY (r.id<=p_after),r.id LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.mkm_maintenance_schedule_ids(bigint) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('027_provisioning_decommission.sql');
COMMIT;
