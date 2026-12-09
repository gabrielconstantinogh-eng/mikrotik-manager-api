-- Run as DBA after migration 016; no direct table privileges for signer.
BEGIN;
GRANT EXECUTE ON FUNCTION public.mkm_renewal_candidates() TO mkm_certificate_manager;
GRANT EXECUTE ON FUNCTION public.mkm_renewal_plan(BIGINT) TO mkm_certificate_manager;
DO $$ BEGIN
 IF has_any_column_privilege('mkm_certificate_manager','public.provisioning_certificate_renewals','SELECT')
    OR has_any_column_privilege('mkm_certificate_manager','public.provisioning_certificate_renewals','INSERT')
    OR has_any_column_privilege('mkm_certificate_manager','public.provisioning_certificate_renewals','UPDATE')
    OR has_table_privilege('mkm_certificate_manager','public.provisioning_certificate_renewals','DELETE')
    OR has_any_column_privilege('mkm_certificate_manager','public.monitoring_settings','SELECT')
    OR has_any_column_privilege('mkm_certificate_manager','public.equipments','SELECT')
    OR has_schema_privilege('mkm_certificate_manager','public','CREATE')
 THEN RAISE EXCEPTION 'Privilégios incompatíveis com planejador de renovação'; END IF;
END $$;
COMMIT;
