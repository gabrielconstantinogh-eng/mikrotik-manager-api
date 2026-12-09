BEGIN;
-- Metadata only; neither function exposes private keys or REST ciphertext.
CREATE FUNCTION public.mkm_renewal_verification_jobs(p_id BIGINT)
RETURNS TABLE(renewal_id TEXT) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT v.renewal_id FROM public.mkm_renewal_verification_candidate v
 WHERE v.reservation_id=p_id::text AND v.auth_method='ssh'
 ORDER BY v.renewal_id LIMIT 2
$$;
REVOKE ALL ON FUNCTION public.mkm_renewal_verification_jobs(BIGINT) FROM PUBLIC;
CREATE FUNCTION public.mkm_maintenance_confirmed(p_id BIGINT,p_job BIGINT)
RETURNS JSONB LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',j.reservation_id::text,'job',j.id::text,
 'host',host(r.address),'old',old.fingerprint_sha256::text,'hash',s.csr_sha256::text)
 FROM public.provisioning_certificate_renewals j
 JOIN public.provisioning_reservations r ON r.id=j.reservation_id
 JOIN public.provisioning_renewal_csrs s ON s.renewal_id=j.id
 JOIN public.provisioning_certificates old ON old.id=j.previous_certificate_id AND old.reservation_id=j.reservation_id
 JOIN public.provisioning_certificates n ON n.id=j.new_certificate_id AND n.reservation_id=j.reservation_id AND n.csr_sha256=s.csr_sha256
 WHERE j.reservation_id=p_id AND j.id=p_job AND j.confirmed_at IS NOT NULL AND j.superseded_at IS NULL
 AND old.revoked_at=j.confirmed_at
$$;
REVOKE ALL ON FUNCTION public.mkm_maintenance_confirmed(BIGINT,BIGINT) FROM PUBLIC;
INSERT INTO public.schema_migrations(version) VALUES('024_renewal_scheduling.sql');
COMMIT;
