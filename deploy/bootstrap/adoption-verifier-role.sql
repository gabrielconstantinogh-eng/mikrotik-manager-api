-- Execute once as DBA. Only a dedicated local peer-authenticated verifier.
BEGIN;
CREATE ROLE mkm_adoption_verify LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO mkm_adoption_verify;
GRANT EXECUTE ON FUNCTION public.mkm_adoption_candidate(bigint,bigint),public.mkm_adoption_commit(bigint,bigint,text,text,double precision,timestamptz) TO mkm_adoption_verify;
DO $$ BEGIN
 IF has_any_column_privilege('mkm_adoption_verify','public.equipments','UPDATE') OR has_any_column_privilege('mkm_adoption_verify','public.provisioning_bootstrap_credentials','SELECT') OR has_table_privilege('mkm_adoption_verify','public.provisioning_adoptions','SELECT') OR has_function_privilege('mkm_adoption_verify','public.mkm_adoption_prepare(bigint,bigint,bigint,text)','EXECUTE') THEN RAISE EXCEPTION 'adoption verifier excessive privileges'; END IF;
END $$;
COMMIT;
