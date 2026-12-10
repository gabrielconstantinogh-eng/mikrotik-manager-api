-- DBA: psql -v api_role=ACTUAL_API_ROLE -f this-file. No role creation here.
\if :{?api_role}
BEGIN;
GRANT EXECUTE ON FUNCTION public.mkm_decommission_enqueue(bigint,bigint,text,text),public.mkm_decommission_status(bigint),public.mkm_decommission_cleanup(bigint),public.mkm_maintenance_readiness(bigint) TO :"api_role";
COMMIT;
\else
\echo 'Missing api_role; no grants applied'
\quit
\endif
