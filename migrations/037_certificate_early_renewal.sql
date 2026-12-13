BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;

-- Primary authorization is owned by the isolated NOLOGIN schema owner.
-- On other databases the normal 30-day policy remains in force.
DO $guard$
BEGIN
 IF current_database()='mikrotik_manager' AND
 (current_user<>'mkm_primary_owner' OR NOT EXISTS (
  SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('mkm_primary_owner')
 )) THEN RAISE EXCEPTION 'Primary migration requires isolated owner'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version='036_gateway_recovery_profile.sql')
 THEN RAISE EXCEPTION 'Migration 036 required'; END IF;
END $guard$;

CREATE TABLE public.provisioning_early_renewal_authorizations (
 reservation_id bigint NOT NULL,
 certificate_id bigint NOT NULL,
 authorized_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 authorized_by name NOT NULL,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 500),
 PRIMARY KEY(reservation_id,certificate_id),
 FOREIGN KEY(reservation_id,certificate_id)
  REFERENCES public.provisioning_certificates(reservation_id,id) ON DELETE RESTRICT
);
REVOKE ALL ON public.provisioning_early_renewal_authorizations FROM PUBLIC;

-- Preserve every original eligibility predicate except the explicit time-window
-- exception, which applies only to the exact certificate and live SSH authority.
CREATE OR REPLACE VIEW public.mkm_renewal_eligible AS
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
  AND (c.not_after<=statement_timestamp()+interval '30 days'
       OR (current_database()='mikrotik_manager' AND EXISTS (
           SELECT 1 FROM public.provisioning_early_renewal_authorizations x
           JOIN public.provisioning_renewal_credentials k ON k.reservation_id=x.reservation_id
           JOIN public.provisioning_maintenance_ssh s ON s.reservation_id=x.reservation_id
           WHERE x.reservation_id=r.id AND x.certificate_id=c.id
             AND k.auth_method='ssh' AND k.revoked_at IS NULL AND s.revoked_at IS NULL)))
  AND NOT EXISTS (
      SELECT 1 FROM public.provisioning_certificates other
      WHERE other.reservation_id=r.id AND other.id<>c.id
        AND other.revoked_at IS NULL AND other.not_after>statement_timestamp()
  );

REVOKE ALL ON public.mkm_renewal_eligible FROM PUBLIC;

-- INVOKER, no delegated EXECUTE. The DBA must be a real superuser session.
-- Durable authorization survives worker retries; it cannot apply to a successor.
-- No direct job creation, certificate mutation, or network operation here.
CREATE FUNCTION public.mkm_authorize_early_renewal(p_id bigint,p_cert bigint,p_reason text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public SET lock_timeout='5s' AS $$
BEGIN
 IF current_database()<>'mikrotik_manager'
 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
 OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolsuper)
 THEN RAISE EXCEPTION 'DBA authorization required' USING ERRCODE='42501'; END IF;
 IF p_id IS NULL OR p_cert IS NULL OR p_reason IS NULL
 OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500
 THEN RAISE EXCEPTION 'Invalid early renewal request'; END IF;
 PERFORM pg_advisory_xact_lock(704008,hashtext(p_id::text));
 IF NOT public.mkm_renewal_lock_authority(p_id,'ssh') THEN RETURN false; END IF;
 -- Lock certificate metadata before recording the exception.
 PERFORM 1 FROM public.provisioning_certificates c
 WHERE c.reservation_id=p_id AND c.id=p_cert AND c.revoked_at IS NULL
 AND c.not_before<=clock_timestamp() AND c.not_after>clock_timestamp()+interval '30 days'
 FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.provisioning_certificate_renewals j
 WHERE j.reservation_id=p_id AND j.previous_certificate_id=p_cert AND j.superseded_at IS NULL)
 THEN RETURN false; END IF;
 -- A temporary row inside this transaction is safe: other workers cannot see
 -- it until commit. Reuse the exact shared eligibility contract, including
 -- overlap, activation, pool and peer checks.
 INSERT INTO public.provisioning_early_renewal_authorizations
 (reservation_id,certificate_id,authorized_by,reason)
 VALUES(p_id,p_cert,session_user,btrim(p_reason))
 ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.mkm_renewal_eligible v
 WHERE v.reservation_id=p_id AND v.certificate_id=p_cert)
 THEN
  DELETE FROM public.provisioning_early_renewal_authorizations
   WHERE reservation_id=p_id AND certificate_id=p_cert;
  RETURN false;
 END IF;
 INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
 VALUES('provisioning.early_renewal_authorized','provisioning',p_id,
 jsonb_build_object('certificate_id',p_cert::text,'database_actor',session_user,'reason',btrim(p_reason)));
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.mkm_authorize_early_renewal(bigint,bigint,text) FROM PUBLIC;

INSERT INTO public.schema_migrations(version) VALUES('037_certificate_early_renewal.sql');
COMMIT;
