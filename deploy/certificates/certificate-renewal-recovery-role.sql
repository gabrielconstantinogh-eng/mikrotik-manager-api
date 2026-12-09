BEGIN;
REVOKE ALL ON FUNCTION public.mkm_renewal_recover(BIGINT,BIGINT) FROM mkm_certificate_manager,mkm_certificate_renewal;
DO $$ DECLARE r TEXT; BEGIN
 FOREACH r IN ARRAY ARRAY['mkm_certificate_manager','mkm_certificate_renewal'] LOOP
 IF has_function_privilege(r,'public.mkm_renewal_recover(bigint,bigint)','EXECUTE')
 OR has_any_column_privilege(r,'public.provisioning_certificate_renewals','UPDATE')
 OR has_any_column_privilege(r,'public.provisioning_certificate_renewals','INSERT')
 OR has_table_privilege(r,'public.provisioning_certificate_renewals','DELETE')
 THEN RAISE EXCEPTION 'Privilegios incompativeis com recuperacao'; END IF;
 END LOOP;
END $$;
COMMIT;
