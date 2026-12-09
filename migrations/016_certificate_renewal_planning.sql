BEGIN;

-- A plan is durable intent only; it never authorizes issuance or revocation.
ALTER TABLE public.provisioning_certificates
    ADD CONSTRAINT provisioning_certificates_reservation_id_id_unique
    UNIQUE (reservation_id,id);

CREATE TABLE public.provisioning_certificate_renewals (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    reservation_id BIGINT NOT NULL,
    previous_certificate_id BIGINT NOT NULL UNIQUE,
    planned_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (reservation_id,previous_certificate_id)
        REFERENCES public.provisioning_certificates(reservation_id,id) ON DELETE RESTRICT
);
REVOKE ALL ON public.provisioning_certificate_renewals FROM PUBLIC;

-- Only activated, currently eligible devices with exactly one live certificate.
-- Expired certificates and overlapping rotations need a separate recovery flow.
CREATE VIEW public.mkm_renewal_eligible AS
SELECT r.id AS reservation_id,c.id AS certificate_id,c.not_after
FROM public.provisioning_reservations r
JOIN public.provisioning_activations a ON a.reservation_id=r.id
JOIN public.equipments e ON e.id=a.equipment_id AND e.provisioning_reservation_id=r.id
JOIN public.monitoring_settings m ON m.equipment_id=e.id
JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
JOIN public.provisioning_address_pool p ON p.address=r.address
JOIN public.provisioning_certificates c ON c.reservation_id=r.id
WHERE r.state='key_received' AND e.host=host(r.address)
  AND m.enabled AND m.rest_port=8443 AND p.enabled
  AND w.desired_state='present' AND w.observed_state='installed'
  AND c.revoked_at IS NULL AND c.not_before<=statement_timestamp()
  AND c.not_after>statement_timestamp()
  AND c.not_after<=statement_timestamp()+interval '30 days'
  AND NOT EXISTS (
      SELECT 1 FROM public.provisioning_certificates other
      WHERE other.reservation_id=r.id AND other.id<>c.id
        AND other.revoked_at IS NULL AND other.not_after>statement_timestamp()
  );
REVOKE ALL ON public.mkm_renewal_eligible FROM PUBLIC;

CREATE FUNCTION public.mkm_renewal_candidates()
RETURNS TABLE(reservation_id TEXT) LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,public AS $$
 SELECT v.reservation_id::text FROM public.mkm_renewal_eligible v
 WHERE NOT EXISTS (SELECT 1 FROM public.provisioning_certificate_renewals j
                   WHERE j.previous_certificate_id=v.certificate_id)
 ORDER BY v.not_after,v.reservation_id LIMIT 251
$$;
REVOKE ALL ON FUNCTION public.mkm_renewal_candidates() FROM PUBLIC;

CREATE FUNCTION public.mkm_renewal_plan(p_id BIGINT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
DECLARE old_cert BIGINT; job BIGINT;
BEGIN
    -- Same advisory lock as Certificate Service. Recheck after lock acquisition.
    PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
    SELECT v.certificate_id INTO old_cert FROM public.mkm_renewal_eligible v
    WHERE v.reservation_id=p_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    INSERT INTO public.provisioning_certificate_renewals(reservation_id,previous_certificate_id)
      VALUES(p_id,old_cert) ON CONFLICT(previous_certificate_id) DO NOTHING
      RETURNING id INTO job;
    IF FOUND THEN
        INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
          VALUES('provisioning.certificate_renewal_planned','provisioning',p_id,
            jsonb_build_object('renewal_id',job::text,'previous_certificate_id',old_cert::text));
        RETURN jsonb_build_object('id',job::text,'created',true);
    END IF;
    SELECT id INTO job FROM public.provisioning_certificate_renewals
      WHERE previous_certificate_id=old_cert AND reservation_id=p_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('id',job::text,'created',false);
END $$;
REVOKE ALL ON FUNCTION public.mkm_renewal_plan(BIGINT) FROM PUBLIC;

INSERT INTO public.schema_migrations(version) VALUES('016_certificate_renewal_planning.sql');
COMMIT;
