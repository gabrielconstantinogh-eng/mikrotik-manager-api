BEGIN;
-- The original state check is unnamed. Identify it structurally and refuse drift.
DO $$ DECLARE n TEXT; total INTEGER; BEGIN
 SELECT count(*),min(conname::text) INTO total,n FROM pg_constraint
 WHERE conrelid='public.provisioning_reservations'::regclass AND contype='c'
 AND pg_get_constraintdef(oid) LIKE '%state%key_received%'
 AND pg_get_constraintdef(oid) LIKE '%cancelled_at%';
 IF total<>1 THEN RAISE EXCEPTION 'unexpected reservation state constraint'; END IF;
 EXECUTE format('ALTER TABLE public.provisioning_reservations DROP CONSTRAINT %I',n);
END $$;
ALTER TABLE public.provisioning_reservations ADD CONSTRAINT provisioning_reservation_lifecycle_state CHECK (
 (state='reserved' AND token_hash IS NOT NULL AND public_key IS NULL AND key_received_at IS NULL AND cancelled_at IS NULL) OR
 (state='key_received' AND token_hash IS NULL AND public_key IS NOT NULL AND key_received_at IS NOT NULL AND cancelled_at IS NULL) OR
 (state='cancelled' AND token_hash IS NULL AND public_key IS NULL AND key_received_at IS NULL AND cancelled_at IS NOT NULL) OR
 (state='retired' AND token_hash IS NULL AND public_key IS NOT NULL AND key_received_at IS NOT NULL AND cancelled_at IS NULL));
CREATE TABLE public.provisioning_lifecycle (
 reservation_id BIGINT PRIMARY KEY REFERENCES public.provisioning_reservations(id) ON DELETE RESTRICT,
 reason TEXT NOT NULL CHECK(reason IN ('operator','expired')),
 pool_was_enabled BOOLEAN NOT NULL DEFAULT false,
 requested_by BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
 requested_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 isolated_at TIMESTAMPTZ,
 released_at TIMESTAMPTZ,
 released_by BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
 CHECK(isolated_at IS NULL OR isolated_at>=requested_at),
 CHECK(released_at IS NULL OR (isolated_at IS NOT NULL AND released_at>=isolated_at))
);
REVOKE ALL ON public.provisioning_lifecycle FROM PUBLIC;
-- Even old manual CRUD cannot take a quarantined address after state becomes retired.
CREATE FUNCTION public.mkm_lifecycle_guard_host() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$ BEGIN
 IF TG_OP='UPDATE' AND NEW.host=OLD.host AND NEW.provisioning_reservation_id IS NOT DISTINCT FROM OLD.provisioning_reservation_id THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM public.provisioning_lifecycle l JOIN public.provisioning_reservations r ON r.id=l.reservation_id
   WHERE l.released_at IS NULL AND host(r.address)=trim(NEW.host)) THEN
   RAISE EXCEPTION 'Endereco em quarentena' USING ERRCODE='23505',CONSTRAINT='equipments_provisioning_reserved_host';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.mkm_lifecycle_guard_host() FROM PUBLIC;
CREATE TRIGGER trg_lifecycle_guard_host BEFORE INSERT OR UPDATE OF host,provisioning_reservation_id ON public.equipments
 FOR EACH ROW EXECUTE FUNCTION public.mkm_lifecycle_guard_host();
-- A disabled quarantine cannot be enabled through an ordinary pool update.
CREATE FUNCTION public.mkm_lifecycle_guard_pool() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$ BEGIN
 IF NEW.enabled AND EXISTS(SELECT 1 FROM public.provisioning_lifecycle l JOIN public.provisioning_reservations r ON r.id=l.reservation_id WHERE l.released_at IS NULL AND r.address=NEW.address) THEN
  RAISE EXCEPTION 'Endereco em quarentena' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.mkm_lifecycle_guard_pool() FROM PUBLIC;
CREATE TRIGGER trg_lifecycle_guard_pool BEFORE UPDATE OF enabled ON public.provisioning_address_pool FOR EACH ROW EXECUTE FUNCTION public.mkm_lifecycle_guard_pool();
-- Prevent accidental re-enabling or storing credentials through the old monitor API.
CREATE FUNCTION public.mkm_lifecycle_guard_monitor() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$ BEGIN
 IF (NEW.enabled OR NEW.password_ciphertext IS NOT NULL OR NEW.password_nonce IS NOT NULL OR NEW.password_auth_tag IS NOT NULL)
 AND EXISTS(SELECT 1 FROM public.equipments e JOIN public.provisioning_lifecycle l ON l.reservation_id=e.provisioning_reservation_id WHERE e.id=NEW.equipment_id) THEN
   RAISE EXCEPTION 'Equipamento desprovisionado' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.mkm_lifecycle_guard_monitor() FROM PUBLIC;
CREATE TRIGGER trg_lifecycle_guard_monitor BEFORE INSERT OR UPDATE OF enabled,password_ciphertext,password_nonce,password_auth_tag ON public.monitoring_settings
 FOR EACH ROW EXECUTE FUNCTION public.mkm_lifecycle_guard_monitor();
-- DBA-only. No grant to API, maintenance, signer or WireGuard agent.
CREATE FUNCTION public.mkm_lifecycle_request(p_id BIGINT,p_actor BIGINT,p_reason TEXT)
RETURNS TEXT LANGUAGE plpgsql SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE r public.provisioning_reservations%ROWTYPE; l public.provisioning_lifecycle%ROWTYPE; ts TIMESTAMPTZ; was_enabled BOOLEAN;
BEGIN
 IF p_id IS NULL OR p_id<1 OR p_reason IS NULL OR p_reason NOT IN ('operator','expired') THEN RETURN 'denied'; END IF;
 IF p_reason='operator' AND (p_actor IS NULL OR NOT EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND is_active)) THEN RETURN 'denied'; END IF;
 IF p_reason='expired' AND p_actor IS NOT NULL THEN RETURN 'denied'; END IF;
 -- Serialize with allocation/activation and with the real peer reconciler.
 IF NOT pg_try_advisory_xact_lock(704007::bigint) THEN RETURN 'busy'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 LOCK TABLE public.equipments IN SHARE ROW EXCLUSIVE MODE;
 PERFORM 1 FROM public.provisioning_bootstrap_sessions WHERE reservation_id=p_id FOR UPDATE;
 SELECT * INTO r FROM public.provisioning_reservations WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RETURN 'denied'; END IF;
 SELECT * INTO l FROM public.provisioning_lifecycle WHERE reservation_id=p_id FOR UPDATE;
 IF FOUND THEN RETURN CASE WHEN l.released_at IS NOT NULL THEN 'released' WHEN l.isolated_at IS NOT NULL THEN 'isolated' ELSE 'requested' END; END IF;
 IF r.state NOT IN ('reserved','key_received') THEN RETURN 'denied'; END IF;
 IF p_reason='expired' AND NOT (
  (r.state='reserved' AND r.token_expires_at<=clock_timestamp()) OR
  (r.state='key_received' AND EXISTS(SELECT 1 FROM public.provisioning_bootstrap_sessions s WHERE s.reservation_id=p_id AND (s.aborted_at IS NOT NULL OR s.expires_at<=clock_timestamp()))
   AND NOT EXISTS(SELECT 1 FROM public.provisioning_activations WHERE reservation_id=p_id)
   AND NOT EXISTS(SELECT 1 FROM public.equipments WHERE provisioning_reservation_id=p_id))) THEN RETURN 'denied'; END IF;
 ts:=clock_timestamp();
 IF r.state='reserved' THEN
  -- Never claimed: no kernel key, no lease quarantine necessary. Refuse anomalous rows.
  IF EXISTS(SELECT 1 FROM public.provisioning_wireguard_peers WHERE reservation_id=p_id)
   OR EXISTS(SELECT 1 FROM public.provisioning_bootstrap_sessions WHERE reservation_id=p_id)
   OR EXISTS(SELECT 1 FROM public.provisioning_certificates WHERE reservation_id=p_id)
   OR EXISTS(SELECT 1 FROM public.equipments WHERE provisioning_reservation_id=p_id) THEN RETURN 'denied'; END IF;
  UPDATE public.provisioning_reservations SET state='cancelled',token_hash=NULL,cancelled_at=ts WHERE id=p_id;
  INSERT INTO public.provisioning_lifecycle(reservation_id,reason,requested_by,requested_at,isolated_at,released_at,released_by) VALUES(p_id,p_reason,p_actor,ts,ts,ts,p_actor);
  INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details) VALUES(p_actor,'provisioning.lifecycle_unused_released','provisioning',p_id,jsonb_build_object('reason',p_reason,'address',host(r.address)));
  RETURN 'released';
 END IF;
 SELECT enabled INTO was_enabled FROM public.provisioning_address_pool WHERE address=r.address FOR UPDATE;
 INSERT INTO public.provisioning_lifecycle(reservation_id,reason,requested_by,requested_at,pool_was_enabled) VALUES(p_id,p_reason,p_actor,ts,was_enabled);
 UPDATE public.provisioning_address_pool SET enabled=false WHERE address=r.address;
 UPDATE public.monitoring_settings m SET enabled=false,password_ciphertext=NULL,password_nonce=NULL,password_auth_tag=NULL,status='unknown',last_error=NULL
 FROM public.equipments e WHERE m.equipment_id=e.id AND e.provisioning_reservation_id=p_id;
 UPDATE public.equipments SET password_ciphertext=NULL,password_nonce=NULL,password_auth_tag=NULL WHERE provisioning_reservation_id=p_id;
 UPDATE public.provisioning_bootstrap_sessions SET aborted_at=COALESCE(aborted_at,ts) WHERE reservation_id=p_id;
 DELETE FROM public.provisioning_bootstrap_credentials WHERE reservation_id=p_id;
 UPDATE public.provisioning_renewal_credentials SET revoked_at=ts WHERE reservation_id=p_id AND revoked_at IS NULL;
 UPDATE public.provisioning_maintenance_ssh SET revoked_at=ts WHERE reservation_id=p_id AND revoked_at IS NULL;
 UPDATE public.provisioning_certificates SET revoked_at=ts,revoked_by=p_actor WHERE reservation_id=p_id AND revoked_at IS NULL;
 -- Require a fresh observation, even if a previous attempt reported absence.
 INSERT INTO public.provisioning_wireguard_peers(reservation_id,desired_state,observed_state) VALUES(p_id,'absent','pending')
 ON CONFLICT(reservation_id) DO UPDATE SET desired_state='absent',observed_state='pending',observed_at=NULL,error_code=NULL;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details) VALUES(p_actor,'provisioning.lifecycle_requested','provisioning',p_id,jsonb_build_object('reason',p_reason,'address',host(r.address)));
 RETURN 'requested';
END $$;
REVOKE ALL ON FUNCTION public.mkm_lifecycle_request(BIGINT,BIGINT,TEXT) FROM PUBLIC;
CREATE FUNCTION public.mkm_lifecycle_finalize(p_id BIGINT,p_actor BIGINT)
RETURNS TEXT LANGUAGE plpgsql SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE l public.provisioning_lifecycle%ROWTYPE; r public.provisioning_reservations%ROWTYPE; ts TIMESTAMPTZ;
BEGIN
 IF p_id IS NULL OR p_actor IS NULL OR NOT EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND is_active) THEN RETURN 'denied'; END IF;
 IF NOT pg_try_advisory_xact_lock(704007::bigint) THEN RETURN 'busy'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 LOCK TABLE public.equipments IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO r FROM public.provisioning_reservations WHERE id=p_id FOR UPDATE;
 SELECT * INTO l FROM public.provisioning_lifecycle WHERE reservation_id=p_id FOR UPDATE;
 IF NOT FOUND THEN RETURN 'denied'; END IF;
 IF l.released_at IS NOT NULL THEN RETURN 'released'; END IF;
 IF l.isolated_at IS NOT NULL THEN RETURN 'isolated'; END IF;
 IF r.state<>'key_received' OR NOT EXISTS(SELECT 1 FROM public.provisioning_address_pool WHERE address=r.address AND NOT enabled)
 OR NOT EXISTS(SELECT 1 FROM public.provisioning_wireguard_peers WHERE reservation_id=p_id AND desired_state='absent' AND observed_state='absent' AND observed_at>=l.requested_at AND observed_at>=clock_timestamp()-interval '2 minutes' AND error_code IS NULL)
 OR EXISTS(SELECT 1 FROM public.provisioning_certificates WHERE reservation_id=p_id AND revoked_at IS NULL)
 OR EXISTS(SELECT 1 FROM public.provisioning_renewal_credentials WHERE reservation_id=p_id AND revoked_at IS NULL)
 OR EXISTS(SELECT 1 FROM public.provisioning_maintenance_ssh WHERE reservation_id=p_id AND revoked_at IS NULL)
 OR EXISTS(SELECT 1 FROM public.monitoring_settings m JOIN public.equipments e ON e.id=m.equipment_id WHERE e.provisioning_reservation_id=p_id AND (m.enabled OR m.password_ciphertext IS NOT NULL))
 THEN RETURN 'waiting'; END IF;
 ts:=clock_timestamp();
 UPDATE public.provisioning_reservations SET state='retired' WHERE id=p_id;
 UPDATE public.provisioning_lifecycle SET isolated_at=ts WHERE reservation_id=p_id;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details) VALUES(p_actor,'provisioning.lifecycle_isolated','provisioning',p_id,jsonb_build_object('address',host(r.address)));
 RETURN 'isolated';
END $$;
REVOKE ALL ON FUNCTION public.mkm_lifecycle_finalize(BIGINT,BIGINT) FROM PUBLIC;
-- Release only unactivated devices. The caller is a trusted DBA/root operator,
-- attesting a fresh kernel inspection of both key absence and IP non-overlap.
CREATE FUNCTION public.mkm_lifecycle_release_abandoned(p_id BIGINT,p_actor BIGINT,p_checked_at TIMESTAMPTZ)
RETURNS TEXT LANGUAGE plpgsql SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE l public.provisioning_lifecycle%ROWTYPE; r public.provisioning_reservations%ROWTYPE;
BEGIN
 IF p_id IS NULL OR p_actor IS NULL OR p_checked_at IS NULL OR NOT EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND is_active)
 OR p_checked_at>clock_timestamp() OR p_checked_at<clock_timestamp()-interval '30 seconds' THEN RETURN 'denied'; END IF;
 IF NOT pg_try_advisory_xact_lock(704007::bigint) THEN RETURN 'busy'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 LOCK TABLE public.equipments IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO r FROM public.provisioning_reservations WHERE id=p_id FOR UPDATE;
 SELECT * INTO l FROM public.provisioning_lifecycle WHERE reservation_id=p_id FOR UPDATE;
 IF NOT FOUND THEN RETURN 'denied'; END IF;
 IF l.released_at IS NOT NULL THEN RETURN 'released'; END IF;
 IF l.isolated_at IS NULL OR NOT l.pool_was_enabled OR r.state<>'retired' OR p_checked_at<l.isolated_at
 OR EXISTS(SELECT 1 FROM public.provisioning_activations WHERE reservation_id=p_id)
 OR EXISTS(SELECT 1 FROM public.equipments WHERE provisioning_reservation_id=p_id OR trim(host)=host(r.address))
 OR EXISTS(SELECT 1 FROM public.provisioning_reservations WHERE address=r.address AND id<>p_id AND state IN ('reserved','key_received'))
 OR NOT EXISTS(SELECT 1 FROM public.provisioning_wireguard_peers WHERE reservation_id=p_id AND desired_state='absent' AND observed_state='absent' AND error_code IS NULL)
 OR EXISTS(SELECT 1 FROM public.provisioning_certificates WHERE reservation_id=p_id AND revoked_at IS NULL)
 THEN RETURN 'denied'; END IF;
 PERFORM 1 FROM public.provisioning_address_pool WHERE address=r.address AND NOT enabled FOR UPDATE;
 IF NOT FOUND THEN RETURN 'denied'; END IF;
 UPDATE public.provisioning_lifecycle SET released_at=clock_timestamp(),released_by=p_actor WHERE reservation_id=p_id;
 UPDATE public.provisioning_address_pool SET enabled=true WHERE address=r.address;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details) VALUES(p_actor,'provisioning.lifecycle_address_released','provisioning',p_id,jsonb_build_object('address',host(r.address),'kernel_checked_at',p_checked_at));
 RETURN 'released';
END $$;
REVOKE ALL ON FUNCTION public.mkm_lifecycle_release_abandoned(BIGINT,BIGINT,TIMESTAMPTZ) FROM PUBLIC;
CREATE FUNCTION public.mkm_lifecycle_expire(p_limit INTEGER DEFAULT 20)
RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE item RECORD; result TEXT; requested INTEGER:=0; released INTEGER:=0; skipped INTEGER:=0;
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'invalid limit'; END IF;
 FOR item IN SELECT r.id FROM public.provisioning_reservations r LEFT JOIN public.provisioning_bootstrap_sessions s ON s.reservation_id=r.id
 WHERE NOT EXISTS(SELECT 1 FROM public.provisioning_lifecycle l WHERE l.reservation_id=r.id)
 AND ((r.state='reserved' AND r.token_expires_at<=clock_timestamp()) OR (r.state='key_received' AND (s.aborted_at IS NOT NULL OR s.expires_at<=clock_timestamp())
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_activations a WHERE a.reservation_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM public.equipments e WHERE e.provisioning_reservation_id=r.id)))
 ORDER BY r.id LIMIT p_limit LOOP
  result:=public.mkm_lifecycle_request(item.id,NULL,'expired');
  IF result='requested' THEN requested:=requested+1; ELSIF result='released' THEN released:=released+1; ELSE skipped:=skipped+1; END IF;
 END LOOP;
 RETURN jsonb_build_object('requested',requested,'released',released,'skipped',skipped);
END $$;
REVOKE ALL ON FUNCTION public.mkm_lifecycle_expire(INTEGER) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('025_provisioning_lifecycle.sql');
COMMIT;
