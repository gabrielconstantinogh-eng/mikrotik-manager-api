-- DBA only: psql -v api_role=ACTUAL_API_ROLE -f this-file.
-- Do not use the database owner or the transport role for the API.
\set ON_ERROR_STOP on
\if :{?api_role}
BEGIN;
GRANT EXECUTE ON FUNCTION public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea) TO :"api_role";
COMMIT;
\else
\echo 'Missing api_role; no grants applied'
\endif
