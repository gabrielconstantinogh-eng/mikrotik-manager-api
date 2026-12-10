-- DBA only: psql -v transport_role=ACTUAL_TRANSPORT_ROLE -f this-file.
-- Dedicated non-owner role; never grant to the public API role.
-- Do not apply until the isolated transport is ready for homologation.
\set ON_ERROR_STOP on
\if :{?transport_role}
BEGIN;
GRANT EXECUTE ON FUNCTION public.mkm_gateway_claim(bigint,bigint,bytea),
 public.mkm_gateway_live(bigint), public.mkm_gateway_end(bigint,text),
 public.mkm_gateway_start_allowed() TO :"transport_role";
COMMIT;
\else
\echo 'Missing transport_role; no grants applied'
\endif
