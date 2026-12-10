BEGIN;
GRANT EXECUTE ON FUNCTION public.mkm_maintenance_schedule_ids(bigint) TO mkm_maintenance,mkm_certificate_verifier;
COMMIT;
