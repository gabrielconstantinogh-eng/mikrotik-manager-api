BEGIN;
-- Enrollment and pin changes are DBA-only, never learned from an SSH response.
CREATE TABLE public.provisioning_maintenance_ssh (
 reservation_id BIGINT PRIMARY KEY REFERENCES public.provisioning_activations(reservation_id) ON DELETE RESTRICT,
 host_fingerprint TEXT NOT NULL UNIQUE CHECK(host_fingerprint ~ '^SHA256:[A-Za-z0-9+/]{43}$'),
 enrolled_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 revoked_at TIMESTAMPTZ
);
REVOKE ALL ON public.provisioning_maintenance_ssh FROM PUBLIC;
CREATE FUNCTION public.mkm_maintenance_target(p_id BIGINT)
RETURNS JSONB LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('reservation_id',r.id::text,'equipment_id',e.id::text,
 'host',host(r.address),'host_fingerprint',s.host_fingerprint)
 FROM public.provisioning_maintenance_ssh s
 JOIN public.provisioning_activations a ON a.reservation_id=s.reservation_id
 JOIN public.provisioning_reservations r ON r.id=a.reservation_id
 JOIN public.equipments e ON e.id=a.equipment_id AND e.provisioning_reservation_id=r.id
 JOIN public.monitoring_settings m ON m.equipment_id=e.id
 JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
 JOIN public.provisioning_address_pool p ON p.address=r.address
 WHERE r.id=p_id AND s.revoked_at IS NULL AND r.state='key_received'
 AND e.host=host(r.address) AND m.enabled AND m.rest_port=8443 AND p.enabled
 AND w.desired_state='present' AND w.observed_state='installed'
$$;
REVOKE ALL ON FUNCTION public.mkm_maintenance_target(BIGINT) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('022_provisioning_maintenance_ssh.sql');
COMMIT;
