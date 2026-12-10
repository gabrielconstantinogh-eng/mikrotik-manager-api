BEGIN;
-- A claimed session remains a release barrier until the trusted transport
-- reports socket closure. Expiration, logout and a missing process are NOT
-- closure evidence. This deliberately fails closed after a crash.
CREATE FUNCTION public.mkm_gateway_unclosed(p_id bigint)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.gateway_sessions
 WHERE reservation_id=p_id AND claimed_at IS NOT NULL AND ended_at IS NULL)
$$;
REVOKE ALL ON FUNCTION public.mkm_gateway_unclosed(bigint) FROM PUBLIC;

-- Decommission enqueue/request share the reservation advisory lock with
-- issue/claim. Invalidate unclaimed tickets, but never manufacture an end
-- receipt for a claimed session.
CREATE FUNCTION public.mkm_gateway_cancel_pending()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 WITH cancelled AS (
  UPDATE public.gateway_sessions SET ticket_hash=NULL,ended_at=clock_timestamp(),end_reason='revoked'
  WHERE reservation_id=NEW.reservation_id AND claimed_at IS NULL AND ended_at IS NULL
  RETURNING id,actor_id,reservation_id
 )
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
 SELECT u.id,'gateway.session_ended','gateway_session',c.id,
 jsonb_build_object('reason','revoked','reservation_id',c.reservation_id::text)
 FROM cancelled c LEFT JOIN public.users u ON u.id=c.actor_id;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.mkm_gateway_cancel_pending() FROM PUBLIC;
CREATE TRIGGER trg_gateway_cancel_decommission AFTER INSERT ON public.provisioning_decommission
 FOR EACH ROW EXECUTE FUNCTION public.mkm_gateway_cancel_pending();
CREATE TRIGGER trg_gateway_cancel_lifecycle AFTER INSERT ON public.provisioning_lifecycle
 FOR EACH ROW EXECUTE FUNCTION public.mkm_gateway_cancel_pending();

-- Defense in depth for every ordinary lifecycle isolation/release path.
CREATE FUNCTION public.mkm_gateway_guard_lifecycle()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF ((NEW.isolated_at IS NOT NULL AND NEW.isolated_at IS DISTINCT FROM OLD.isolated_at)
 OR (NEW.released_at IS NOT NULL AND NEW.released_at IS DISTINCT FROM OLD.released_at))
 AND public.mkm_gateway_unclosed(NEW.reservation_id) THEN
  RAISE EXCEPTION 'Administrative gateway sessions not closed' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.mkm_gateway_guard_lifecycle() FROM PUBLIC;
CREATE TRIGGER trg_gateway_guard_lifecycle BEFORE UPDATE OF isolated_at,released_at ON public.provisioning_lifecycle
 FOR EACH ROW EXECUTE FUNCTION public.mkm_gateway_guard_lifecycle();

-- Keep the existing lifecycle checks and grants. Return waiting rather
-- than throwing during the normal worker retry loop.
CREATE OR REPLACE FUNCTION public.mkm_lifecycle_finalize(p_id BIGINT,p_actor BIGINT)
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
 -- A claimed gateway session is a durable fence, even after timeout or crash.
 IF public.mkm_gateway_unclosed(p_id) THEN RETURN 'waiting'; END IF;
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
REVOKE ALL ON FUNCTION public.mkm_lifecycle_finalize(bigint,bigint) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('031_gateway_lifecycle_fence.sql');
COMMIT;
