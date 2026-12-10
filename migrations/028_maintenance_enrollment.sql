BEGIN;
-- Reprovisioning the same router may legitimately retain its SSH host key.
-- Never permit the same host pin in two active enrollments.
ALTER TABLE public.provisioning_maintenance_ssh DROP CONSTRAINT provisioning_maintenance_ssh_host_fingerprint_key;
CREATE UNIQUE INDEX uq_maintenance_active_host_fingerprint ON public.provisioning_maintenance_ssh(host_fingerprint) WHERE revoked_at IS NULL;
-- Private key material never enters PostgreSQL. A request is bound to an
-- authenticated bootstrap session and cannot replace an existing enrollment.
CREATE TABLE public.provisioning_maintenance_enrollment (
 reservation_id bigint PRIMARY KEY REFERENCES public.provisioning_reservations(id) ON DELETE RESTRICT,
 public_key text UNIQUE CHECK(public_key ~ '^ssh-ed25519 [A-Za-z0-9+/]{68}$'),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 enrolled_at timestamptz,
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0)
);
REVOKE ALL ON public.provisioning_maintenance_enrollment FROM PUBLIC;
CREATE FUNCTION public.mkm_enrollment_public(p_id bigint,p_source inet,p_hash bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE k text;
BEGIN
 IF p_id IS NULL OR p_id<1 OR p_source IS NULL OR p_hash IS NULL OR octet_length(p_hash)<>32 THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 PERFORM 1 FROM public.provisioning_bootstrap_sessions s JOIN public.provisioning_reservations r ON r.id=s.reservation_id
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id JOIN public.provisioning_address_pool p ON p.address=r.address
 WHERE r.id=p_id AND r.address=p_source AND s.proof_hash=p_hash AND s.proven_at IS NOT NULL
 AND s.aborted_at IS NULL AND s.expires_at>clock_timestamp() AND r.state='key_received' AND p.enabled
 AND w.desired_state='present' AND w.observed_state='installed'
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_activations a WHERE a.reservation_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_lifecycle l WHERE l.reservation_id=r.id)
 FOR UPDATE OF s;
 IF NOT FOUND THEN RETURN NULL; END IF;
 INSERT INTO public.provisioning_maintenance_enrollment(reservation_id) VALUES(p_id) ON CONFLICT DO NOTHING;
 SELECT public_key INTO k FROM public.provisioning_maintenance_enrollment WHERE reservation_id=p_id;
 RETURN CASE WHEN k IS NULL THEN jsonb_build_object('status','pending') ELSE jsonb_build_object('status','key_ready','publicKey',k) END;
END $$;
REVOKE ALL ON FUNCTION public.mkm_enrollment_public(bigint,inet,bytea) FROM PUBLIC;
-- Candidate must have an unrevoked authenticated tunnel. The worker never
-- chooses an arbitrary host. No automatic overwrite of a previous SSH pin.
CREATE FUNCTION public.mkm_enrollment_target(p_id bigint) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',r.id::text,'host',host(r.address),'wg_key',r.public_key,'public_key',q.public_key,'phase',CASE WHEN q.public_key IS NULL THEN 'key' ELSE 'verify' END,'identity',a.identity)
 FROM public.provisioning_maintenance_enrollment q JOIN public.provisioning_reservations r ON r.id=q.reservation_id
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id JOIN public.provisioning_address_pool p ON p.address=r.address
 JOIN public.provisioning_bootstrap_sessions s ON s.reservation_id=r.id
 LEFT JOIN public.provisioning_activations a ON a.reservation_id=r.id
 LEFT JOIN public.equipments e ON e.id=a.equipment_id AND e.provisioning_reservation_id=r.id
 LEFT JOIN public.monitoring_settings m ON m.equipment_id=e.id
 WHERE r.id=p_id AND q.enrolled_at IS NULL AND r.state='key_received' AND p.enabled
 AND w.desired_state='present' AND w.observed_state='installed' AND s.proven_at IS NOT NULL AND s.aborted_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_lifecycle l WHERE l.reservation_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_decommission d WHERE d.reservation_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_maintenance_ssh z WHERE z.reservation_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_renewal_credentials z WHERE z.reservation_id=r.id)
 AND ((q.public_key IS NULL AND a.reservation_id IS NULL AND s.expires_at>clock_timestamp())
 OR (q.public_key IS NOT NULL AND a.equipment_id IS NOT NULL AND e.host=host(r.address) AND m.enabled AND m.rest_port=8443
 AND EXISTS(SELECT 1 FROM public.provisioning_certificates c WHERE c.reservation_id=r.id AND c.revoked_at IS NULL AND c.not_before<=clock_timestamp() AND c.not_after>clock_timestamp())))
$$;
REVOKE ALL ON FUNCTION public.mkm_enrollment_target(bigint) FROM PUBLIC;
CREATE FUNCTION public.mkm_enrollment_next() RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT t.target FROM public.provisioning_maintenance_enrollment q CROSS JOIN LATERAL (SELECT public.mkm_enrollment_target(q.reservation_id) AS target) t
 WHERE q.next_attempt_at<=clock_timestamp() AND t.target IS NOT NULL
 ORDER BY q.next_attempt_at,q.reservation_id LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.mkm_enrollment_next() FROM PUBLIC;
CREATE FUNCTION public.mkm_enrollment_publish(p_id bigint,p_key text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
BEGIN
 IF p_key IS NULL OR p_key !~ '^ssh-ed25519 [A-Za-z0-9+/]{68}$' THEN RETURN 'denied'; END IF;
 IF NOT pg_try_advisory_xact_lock(704007::bigint) THEN RETURN 'busy'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 IF public.mkm_enrollment_target(p_id)->>'phase' IS DISTINCT FROM 'key' THEN RETURN 'denied'; END IF;
 UPDATE public.provisioning_maintenance_enrollment SET public_key=p_key,attempts=0,next_attempt_at=clock_timestamp() WHERE reservation_id=p_id AND public_key IS NULL;
 IF NOT FOUND THEN RETURN 'denied'; END IF;
 RETURN 'key_ready';
END $$;
REVOKE ALL ON FUNCTION public.mkm_enrollment_publish(bigint,text) FROM PUBLIC;
-- Trusted worker attests fresh pinned SSH authentication, not a router report.
-- Both enrollments commit atomically. No pin replacement or revoked credential reuse.
CREATE FUNCTION public.mkm_enrollment_finish(p_id bigint,p_key text,p_pin text,p_identity text,p_checked timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE t jsonb;
BEGIN
 IF p_pin IS NULL OR p_pin !~ '^SHA256:[A-Za-z0-9+/]{43}$' OR p_checked IS NULL OR p_checked>clock_timestamp() OR p_checked<clock_timestamp()-interval '30 seconds' THEN RETURN 'denied'; END IF;
 IF NOT pg_try_advisory_xact_lock(704007::bigint) THEN RETURN 'busy'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 -- Recheck locks that serialize monitor configuration/activation/lifecycle.
 PERFORM 1 FROM public.provisioning_reservations r JOIN public.provisioning_activations a ON a.reservation_id=r.id JOIN public.equipments e ON e.id=a.equipment_id JOIN public.monitoring_settings m ON m.equipment_id=e.id JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id JOIN public.provisioning_address_pool p ON p.address=r.address WHERE r.id=p_id FOR UPDATE OF r,a,e,m,w,p;
 IF NOT FOUND THEN RETURN 'denied'; END IF;
 t:=public.mkm_enrollment_target(p_id);
 IF t->>'phase' IS DISTINCT FROM 'verify' OR p_key IS NULL OR t->>'public_key' IS DISTINCT FROM p_key OR p_identity IS NULL OR t->>'identity' IS DISTINCT FROM p_identity THEN RETURN 'denied'; END IF;
 INSERT INTO public.provisioning_maintenance_ssh(reservation_id,host_fingerprint) VALUES(p_id,p_pin);
 INSERT INTO public.provisioning_renewal_credentials(reservation_id,auth_method) VALUES(p_id,'ssh');
 UPDATE public.provisioning_maintenance_enrollment SET enrolled_at=clock_timestamp() WHERE reservation_id=p_id;
 INSERT INTO public.audit_logs(action,entity_type,entity_id,details) VALUES('provisioning.maintenance_enrolled','provisioning',p_id,jsonb_build_object('method','ssh'));
 RETURN 'ssh_enrolled';
END $$;
REVOKE ALL ON FUNCTION public.mkm_enrollment_finish(bigint,text,text,text,timestamptz) FROM PUBLIC;
CREATE FUNCTION public.mkm_enrollment_retry(p_id bigint) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 UPDATE public.provisioning_maintenance_enrollment SET attempts=LEAST(attempts+1,1000000),next_attempt_at=clock_timestamp()+make_interval(secs=>LEAST(600,15*(LEAST(attempts,39)+1))) WHERE reservation_id=p_id AND enrolled_at IS NULL
$$;
REVOKE ALL ON FUNCTION public.mkm_enrollment_retry(bigint) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('028_maintenance_enrollment.sql');
COMMIT;
