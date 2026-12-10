BEGIN;
-- Tombstones are retained. No private key material is stored here.
CREATE TABLE public.provisioning_maintenance_key_gc (
 reservation_id bigint PRIMARY KEY REFERENCES public.provisioning_reservations(id) ON DELETE RESTRICT,
 last_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 status text NOT NULL CHECK(status IN ('removed','absent','deferred')),
 completed_at timestamptz,
 CHECK ((status IN ('removed','absent'))=(completed_at IS NOT NULL))
);
REVOKE ALL ON public.provisioning_maintenance_key_gc FROM PUBLIC;
CREATE FUNCTION public.mkm_key_gc_target(p_id bigint) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',r.id::text,'wg_key',r.public_key,'host',host(r.address),
 'automatic',q.reservation_id IS NOT NULL,'public_key',q.public_key,'pin',s.host_fingerprint)
 FROM public.provisioning_reservations r
 JOIN public.provisioning_lifecycle l ON l.reservation_id=r.id
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
 LEFT JOIN public.provisioning_maintenance_enrollment q ON q.reservation_id=r.id
 LEFT JOIN public.provisioning_maintenance_ssh s ON s.reservation_id=r.id
 WHERE r.id=p_id AND r.state='retired' AND l.isolated_at IS NOT NULL
 AND w.desired_state='absent' AND w.observed_state='absent' AND w.observed_at>=l.requested_at AND w.error_code IS NULL
 AND (q.reservation_id IS NOT NULL OR s.reservation_id IS NOT NULL)
 AND (s.reservation_id IS NULL OR s.revoked_at IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_renewal_credentials k WHERE k.reservation_id=r.id AND k.revoked_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_certificates c WHERE c.reservation_id=r.id AND c.revoked_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_bootstrap_credentials c WHERE c.reservation_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_bootstrap_sessions b WHERE b.reservation_id=r.id AND b.aborted_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM public.equipments e LEFT JOIN public.monitoring_settings m ON m.equipment_id=e.id WHERE e.provisioning_reservation_id=r.id AND (e.password_ciphertext IS NOT NULL OR m.enabled OR m.password_ciphertext IS NOT NULL))
 AND NOT EXISTS(SELECT 1 FROM public.provisioning_maintenance_key_gc g WHERE g.reservation_id=r.id AND g.completed_at IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION public.mkm_key_gc_target(bigint) FROM PUBLIC;
CREATE FUNCTION public.mkm_key_gc_next() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT t.target FROM public.provisioning_lifecycle l
 LEFT JOIN public.provisioning_maintenance_key_gc g ON g.reservation_id=l.reservation_id
 CROSS JOIN LATERAL (SELECT public.mkm_key_gc_target(l.reservation_id) AS target) t
 WHERE l.isolated_at IS NOT NULL AND t.target IS NOT NULL
 AND (g.last_attempt_at IS NULL OR g.last_attempt_at<=clock_timestamp()-interval '5 minutes')
 ORDER BY g.last_attempt_at NULLS FIRST,l.reservation_id LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.mkm_key_gc_next() FROM PUBLIC;
CREATE FUNCTION public.mkm_key_gc_record(p_id bigint,p_status text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE ts timestamptz:=clock_timestamp();
BEGIN
 IF p_status IS NULL OR p_status NOT IN ('removed','absent','deferred') THEN RETURN 'denied'; END IF;
 IF NOT pg_try_advisory_xact_lock(704007::bigint) THEN RETURN 'busy'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 IF public.mkm_key_gc_target(p_id) IS NULL THEN RETURN 'denied'; END IF;
 INSERT INTO public.provisioning_maintenance_key_gc(reservation_id,last_attempt_at,status,completed_at)
 VALUES(p_id,ts,p_status,CASE WHEN p_status<>'deferred' THEN ts END)
 ON CONFLICT(reservation_id) DO UPDATE SET last_attempt_at=ts,status=p_status,completed_at=EXCLUDED.completed_at WHERE provisioning_maintenance_key_gc.completed_at IS NULL;
 IF NOT FOUND THEN RETURN 'denied'; END IF;
 IF p_status<>'deferred' THEN
  INSERT INTO public.audit_logs(action,entity_type,entity_id,details) VALUES('provisioning.maintenance_key_gc','provisioning',p_id,jsonb_build_object('status',p_status));
 END IF;
 RETURN p_status;
END $$;
REVOKE ALL ON FUNCTION public.mkm_key_gc_record(bigint,text) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('029_maintenance_key_gc.sql');
COMMIT;
