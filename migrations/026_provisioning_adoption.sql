BEGIN;
CREATE TABLE public.provisioning_adoptions (
 reservation_id bigint PRIMARY KEY REFERENCES public.provisioning_reservations(id) ON DELETE RESTRICT,
 equipment_id bigint NOT NULL REFERENCES public.equipments(id) ON DELETE RESTRICT,
 legacy_host text NOT NULL, legacy_port integer NOT NULL, legacy_username text NOT NULL,
 legacy_updated_at timestamptz NOT NULL,
 expected_identity text NOT NULL CHECK(length(expected_identity) BETWEEN 1 AND 255 AND expected_identity=trim(expected_identity) AND expected_identity !~ '[[:cntrl:]]'),
 prepared_by bigint NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
 prepared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 committed_at timestamptz, cancelled_at timestamptz,
 CHECK(committed_at IS NULL OR cancelled_at IS NULL)
);
CREATE UNIQUE INDEX idx_provisioning_adoption_equipment_pending ON public.provisioning_adoptions(equipment_id) WHERE committed_at IS NULL AND cancelled_at IS NULL;
REVOKE ALL ON public.provisioning_adoptions FROM PUBLIC;
-- DBA prepares an explicitly selected unclaimed bootstrap reservation. No client-supplied credentials.
CREATE FUNCTION public.mkm_adoption_prepare(p_id bigint,p_equipment bigint,p_actor bigint,p_identity text)
RETURNS text LANGUAGE plpgsql SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE e public.equipments%ROWTYPE; r public.provisioning_reservations%ROWTYPE;
BEGIN
 IF p_identity IS NULL OR length(p_identity) NOT BETWEEN 1 AND 255 OR p_identity<>trim(p_identity) OR p_identity ~ '[[:cntrl:]]' OR NOT EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND is_active) THEN RETURN 'denied'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 LOCK TABLE public.equipments IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.provisioning_address_pool IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO e FROM public.equipments WHERE id=p_equipment FOR UPDATE;
 IF NOT FOUND OR e.provisioning_reservation_id IS NOT NULL THEN RETURN 'denied'; END IF;
 SELECT * INTO r FROM public.provisioning_reservations WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR r.state<>'reserved' OR r.created_by IS DISTINCT FROM p_actor OR r.token_expires_at<=clock_timestamp() OR e.host<>trim(e.host) OR host(r.address)=e.host
 OR NOT EXISTS(SELECT 1 FROM public.provisioning_address_pool WHERE address=r.address AND enabled)
 OR EXISTS(SELECT 1 FROM public.provisioning_address_pool WHERE host(address)=trim(e.host))
 OR EXISTS(SELECT 1 FROM public.equipments WHERE id<>e.id AND trim(host)=trim(e.host))
 OR EXISTS(SELECT 1 FROM public.provisioning_adoptions WHERE reservation_id=p_id OR (equipment_id=e.id AND cancelled_at IS NULL))
 OR NOT EXISTS(SELECT 1 FROM public.provisioning_bootstrap_credentials WHERE reservation_id=p_id)
 THEN RETURN 'denied'; END IF;
 INSERT INTO public.provisioning_adoptions(reservation_id,equipment_id,legacy_host,legacy_port,legacy_username,legacy_updated_at,expected_identity,prepared_by)
 VALUES(p_id,e.id,e.host,e.port,e.username,e.updated_at,p_identity,p_actor);
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details) VALUES(p_actor,'provisioning.adoption_prepared','provisioning',p_id,jsonb_build_object('equipment_id',e.id::text,'legacy_host',e.host,'managed_host',host(r.address)));
 RETURN 'prepared';
END $$;
REVOKE ALL ON FUNCTION public.mkm_adoption_prepare(bigint,bigint,bigint,text) FROM PUBLIC;
-- Mark cancelled; reservation must still go through abort/lifecycle, never normal activation.
CREATE FUNCTION public.mkm_adoption_cancel(p_id bigint,p_actor bigint) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$ BEGIN
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 UPDATE public.provisioning_adoptions SET cancelled_at=clock_timestamp() WHERE reservation_id=p_id AND prepared_by=p_actor AND committed_at IS NULL AND cancelled_at IS NULL AND EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND is_active);
 IF NOT FOUND THEN RETURN 'denied'; END IF;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id) VALUES(p_actor,'provisioning.adoption_cancelled','provisioning',p_id);
 RETURN 'cancelled';
END $$;
REVOKE ALL ON FUNCTION public.mkm_adoption_cancel(bigint,bigint) FROM PUBLIC;
-- Old activation code must never create a duplicate from an adoption reservation.
CREATE FUNCTION public.mkm_adoption_block_insert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$ BEGIN
 IF NEW.provisioning_reservation_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.provisioning_adoptions WHERE reservation_id=NEW.provisioning_reservation_id) THEN RAISE EXCEPTION 'Reserva de adocao exige fluxo dedicado' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM public.provisioning_adoptions WHERE committed_at IS NOT NULL AND trim(legacy_host)=trim(NEW.host)) THEN RAISE EXCEPTION 'Endereco legado arquivado' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.mkm_adoption_block_insert() FROM PUBLIC;
CREATE TRIGGER trg_adoption_block_insert BEFORE INSERT ON public.equipments FOR EACH ROW EXECUTE FUNCTION public.mkm_adoption_block_insert();
-- Preserve the legacy host outside the managed pool after adoption. Also reject pool additions while pending.
CREATE FUNCTION public.mkm_adoption_guard_pool() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.provisioning_adoptions WHERE cancelled_at IS NULL AND trim(legacy_host)=host(NEW.address)) THEN RAISE EXCEPTION 'Endereco legado reservado' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.mkm_adoption_guard_pool() FROM PUBLIC;
CREATE TRIGGER trg_adoption_guard_pool BEFORE INSERT OR UPDATE OF address,enabled ON public.provisioning_address_pool FOR EACH ROW EXECUTE FUNCTION public.mkm_adoption_guard_pool();
CREATE FUNCTION public.mkm_adoption_guard_legacy_host() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$ BEGIN
 IF trim(NEW.host)<>trim(OLD.host) AND EXISTS(SELECT 1 FROM public.provisioning_adoptions WHERE committed_at IS NOT NULL AND trim(legacy_host)=trim(NEW.host)) THEN RAISE EXCEPTION 'Endereco legado arquivado' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.mkm_adoption_guard_legacy_host() FROM PUBLIC;
CREATE TRIGGER trg_adoption_guard_legacy_host BEFORE UPDATE OF host ON public.equipments FOR EACH ROW EXECUTE FUNCTION public.mkm_adoption_guard_legacy_host();
-- Only the migration-owner context of the dedicated commit function can change NULL binding.
-- Keep every original host/binding restriction for ordinary CRUD.
CREATE OR REPLACE FUNCTION public.guard_provisioning_reserved_host() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.provisioning_reservation_id IS DISTINCT FROM OLD.provisioning_reservation_id THEN
   IF OLD.provisioning_reservation_id IS NOT NULL OR NEW.provisioning_reservation_id IS NULL OR current_user<>pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid='public.provisioning_adoptions'::regclass)) THEN
    RAISE EXCEPTION 'Vinculo de provisionamento imutavel' USING ERRCODE='23514';
   END IF;
   IF NOT EXISTS(SELECT 1 FROM public.provisioning_adoptions a JOIN public.provisioning_reservations r ON r.id=a.reservation_id WHERE a.reservation_id=NEW.provisioning_reservation_id AND a.equipment_id=OLD.id AND a.legacy_host=OLD.host AND a.legacy_updated_at=OLD.updated_at AND a.committed_at IS NOT NULL AND a.cancelled_at IS NULL AND host(r.address)=NEW.host) THEN
    RAISE EXCEPTION 'Adocao nao autorizada' USING ERRCODE='23514';
   END IF;
  ELSE
   IF trim(NEW.host)=trim(OLD.host) THEN RETURN NEW; END IF;
   IF OLD.provisioning_reservation_id IS NOT NULL THEN RAISE EXCEPTION 'Host gerenciado nao pode ser alterado' USING ERRCODE='23505',CONSTRAINT='equipments_provisioning_reserved_host'; END IF;
  END IF;
 END IF;
 IF NEW.provisioning_reservation_id IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM public.provisioning_reservations r JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id JOIN public.provisioning_address_pool p ON p.address=r.address WHERE r.id=NEW.provisioning_reservation_id AND host(r.address)=NEW.host AND r.state='key_received' AND w.desired_state='present' AND w.observed_state='installed' AND p.enabled) THEN RAISE EXCEPTION 'Vinculo de provisionamento invalido' USING ERRCODE='23505',CONSTRAINT='equipments_provisioning_reserved_host'; END IF;
 ELSIF EXISTS(SELECT 1 FROM public.provisioning_reservations r WHERE r.state IN ('reserved','key_received') AND host(r.address)=trim(NEW.host)) THEN RAISE EXCEPTION 'Endereco reservado para provisionamento' USING ERRCODE='23505',CONSTRAINT='equipments_provisioning_reserved_host'; END IF;
 RETURN NEW;
END $$;
-- Private snapshot of prepared legacy row and eligible bootstrap. Only dedicated verifier receives ciphertext.
CREATE FUNCTION public.mkm_adoption_candidate(p_id bigint,p_actor bigint) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT v || jsonb_build_object('snapshot',encode(sha256(convert_to(v::text,'UTF8')),'hex')) FROM (
 SELECT jsonb_build_object('reservation_id',r.id::text,'equipment_id',e.id::text,'host',host(r.address),'legacy_host',a.legacy_host,'legacy_version',a.legacy_updated_at,'identity',a.expected_identity,'username',k.username,'ciphertext',encode(k.password_ciphertext,'hex'),'nonce',encode(k.password_nonce,'hex'),'auth_tag',encode(k.password_auth_tag,'hex'),'certificate_id',c.id::text,'fingerprint',c.fingerprint_sha256::text) v
 FROM public.provisioning_adoptions a JOIN public.equipments e ON e.id=a.equipment_id
 JOIN public.provisioning_reservations r ON r.id=a.reservation_id
 JOIN public.provisioning_bootstrap_credentials k ON k.reservation_id=r.id
 JOIN public.provisioning_bootstrap_csrs j ON j.reservation_id=r.id
 JOIN public.provisioning_certificates c ON c.id=j.certificate_id AND c.reservation_id=r.id
 WHERE r.id=p_id AND a.prepared_by=p_actor AND a.committed_at IS NULL AND a.cancelled_at IS NULL
 AND e.provisioning_reservation_id IS NULL AND e.host=a.legacy_host AND e.updated_at=a.legacy_updated_at
 AND c.csr_sha256=j.csr_sha256 AND public.mkm_activation_transport_allowed(p_id,host(r.address))
 AND EXISTS(SELECT 1 FROM public.users WHERE id=p_actor AND is_active)
 ) q
$$;
REVOKE ALL ON FUNCTION public.mkm_adoption_candidate(bigint,bigint) FROM PUBLIC;
-- Network evidence is supplied only by the dedicated trusted verifier; recheck everything in transaction.
CREATE FUNCTION public.mkm_adoption_commit(p_id bigint,p_actor bigint,p_snapshot text,p_identity text,p_cpu double precision,p_observed timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE a public.provisioning_adoptions%ROWTYPE; v jsonb; eid bigint; ts timestamptz;
BEGIN
 IF p_snapshot IS NULL OR p_snapshot !~ '^[a-f0-9]{64}$' OR p_identity IS NULL OR p_cpu IS NULL OR NOT (p_cpu BETWEEN 0 AND 100) OR p_observed IS NULL OR p_observed>clock_timestamp() OR p_observed<clock_timestamp()-interval '30 seconds' THEN RETURN 'denied'; END IF;
 IF NOT pg_try_advisory_xact_lock(704007::bigint) THEN RETURN 'busy'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 SELECT equipment_id INTO eid FROM public.provisioning_adoptions WHERE reservation_id=p_id;
 IF NOT FOUND OR NOT pg_try_advisory_xact_lock(-eid) THEN RETURN 'busy'; END IF;
 LOCK TABLE public.equipments IN SHARE ROW EXCLUSIVE MODE;
 SELECT * INTO a FROM public.provisioning_adoptions WHERE reservation_id=p_id FOR UPDATE;
 IF NOT FOUND OR a.prepared_by<>p_actor OR a.cancelled_at IS NOT NULL OR a.committed_at IS NOT NULL THEN RETURN 'denied'; END IF;
 PERFORM 1 FROM public.provisioning_bootstrap_sessions WHERE reservation_id=p_id FOR UPDATE;
 PERFORM 1 FROM public.provisioning_reservations r JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id JOIN public.provisioning_address_pool p ON p.address=r.address JOIN public.provisioning_bootstrap_credentials k ON k.reservation_id=r.id JOIN public.provisioning_bootstrap_csrs j ON j.reservation_id=r.id JOIN public.provisioning_certificates c ON c.id=j.certificate_id WHERE r.id=p_id FOR UPDATE OF r,w,p,k,j,c;
 IF NOT FOUND THEN RETURN 'denied'; END IF;
 v:=public.mkm_adoption_candidate(p_id,p_actor);
 IF v IS NULL OR v->>'snapshot' IS DISTINCT FROM p_snapshot OR v->>'identity' IS DISTINCT FROM p_identity OR p_observed<clock_timestamp()-interval '30 seconds' THEN RETURN 'denied'; END IF;
 ts:=clock_timestamp();
 UPDATE public.provisioning_adoptions SET committed_at=ts WHERE reservation_id=p_id;
 UPDATE public.equipments SET host=v->>'host',provisioning_reservation_id=p_id WHERE id=eid;
 INSERT INTO public.monitoring_settings(equipment_id,enabled,rest_port,username,password_ciphertext,password_nonce,password_auth_tag,status,last_check_at,last_success_at,last_error)
 VALUES(eid,true,8443,v->>'username',decode(v->>'ciphertext','hex'),decode(v->>'nonce','hex'),decode(v->>'auth_tag','hex'),'online',p_observed,p_observed,NULL)
 ON CONFLICT(equipment_id) DO UPDATE SET enabled=true,rest_port=8443,username=EXCLUDED.username,password_ciphertext=EXCLUDED.password_ciphertext,password_nonce=EXCLUDED.password_nonce,password_auth_tag=EXCLUDED.password_auth_tag,status='online',last_check_at=EXCLUDED.last_check_at,last_success_at=EXCLUDED.last_success_at,last_error=NULL;
 UPDATE public.monitoring_event_state SET pending_state=NULL,pending_since=NULL,consecutive_count=0 WHERE equipment_id=eid;
 INSERT INTO public.monitoring_metrics(equipment_id,metric_type,value,unit,collected_at) VALUES(eid,'cpu_load',p_cpu,'percent',p_observed);
 INSERT INTO public.provisioning_activations(reservation_id,equipment_id,certificate_id,identity,first_collected_at,activated_by) VALUES(p_id,eid,(v->>'certificate_id')::bigint,p_identity,p_observed,p_actor);
 DELETE FROM public.provisioning_bootstrap_credentials WHERE reservation_id=p_id;
 INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details) VALUES(p_actor,'provisioning.adopted','provisioning',p_id,jsonb_build_object('equipment_id',eid::text,'legacy_host',a.legacy_host,'managed_host',v->>'host','certificate_id',v->>'certificate_id'));
 RETURN 'adopted';
END $$;
REVOKE ALL ON FUNCTION public.mkm_adoption_commit(bigint,bigint,text,text,double precision,timestamptz) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('026_provisioning_adoption.sql');
COMMIT;
