\set ON_ERROR_STOP on
-- REHEARSAL ONLY. This file intentionally never commits. Do not use on
-- the running primary database. Grants must be restored in the same
-- transaction before a future production cutover.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
SET LOCAL search_path=pg_catalog,public;

DO $preflight$
BEGIN
 IF current_database()<>'mikrotik_manager'
 OR current_setting('port')<>'5432'
 OR NOT (SELECT rolsuper FROM pg_roles WHERE rolname=current_user)
 THEN RAISE EXCEPTION 'Wrong database or DBA identity'; END IF;
 IF (SELECT count(*) FROM public.schema_migrations)<>36
 OR (SELECT max(version) FROM public.schema_migrations)<>'036_gateway_recovery_profile.sql'
 THEN RAISE EXCEPTION 'Unexpected migration level'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba
               WHERE d.datname=current_database() AND r.rolname='mikrotik_manager')
 THEN RAISE EXCEPTION 'Unexpected database owner'; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mkm_primary_owner')
 THEN RAISE EXCEPTION 'New owner already exists; review before continuing'; END IF;
 IF EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
            AND pid<>pg_backend_pid() AND backend_type='client backend')
 THEN RAISE EXCEPTION 'Database still has client connections'; END IF;
 IF EXISTS(SELECT 1 FROM pg_prepared_xacts WHERE database=current_database())
 THEN RAISE EXCEPTION 'Prepared transactions present'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='mikrotik_manager'
               AND rolcanlogin AND NOT rolsuper AND NOT rolcreaterole
               AND NOT rolcreatedb AND NOT rolreplication AND NOT rolbypassrls)
 THEN RAISE EXCEPTION 'Unexpected API role attributes'; END IF;
END $preflight$;

CREATE ROLE mkm_primary_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
 NOINHERIT NOREPLICATION NOBYPASSRLS;

-- Scope ownership changes to this database and its public schema.
-- Never use REASSIGN OWNED here: it also affects shared objects.
ALTER DATABASE mikrotik_manager OWNER TO mkm_primary_owner;
ALTER SCHEMA public OWNER TO mkm_primary_owner;
REVOKE CREATE ON SCHEMA public FROM PUBLIC,mikrotik_manager;
REVOKE CREATE ON DATABASE mikrotik_manager FROM PUBLIC,mikrotik_manager;

DO $transfer$
DECLARE obj record;
BEGIN
 FOR obj IN
  SELECT c.relname,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relowner='mikrotik_manager'::regrole
    AND c.relkind IN ('r','p','v','m','S')
   ORDER BY CASE WHEN c.relkind='S' THEN 2 ELSE 1 END,c.oid
 LOOP
  -- Identity/owned sequences may already follow their table's owner.
  IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='public' AND c.relname=obj.relname
              AND c.relowner='mikrotik_manager'::regrole) THEN
   EXECUTE format('ALTER %s public.%I OWNER TO mkm_primary_owner',
      CASE obj.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
       WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,obj.relname);
  END IF;
 END LOOP;
 FOR obj IN
  SELECT p.oid,p.proname,pg_get_function_identity_arguments(p.oid) AS args
   FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='public' AND p.proowner='mikrotik_manager'::regrole
 LOOP
  EXECUTE format('ALTER ROUTINE public.%I(%s) OWNER TO mkm_primary_owner',obj.proname,obj.args);
 END LOOP;
END $transfer$;

\ir primary-api-grants.sql
\ir primary-technical-grants.sql

DO $verify$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_shdepend WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
           AND refclassid='pg_authid'::regclass AND refobjid='mikrotik_manager'::regrole AND deptype='o')
 THEN RAISE EXCEPTION 'Unexpected remaining API-owned object; inspect catalog'; END IF;
 IF pg_has_role('mikrotik_manager','mkm_primary_owner','MEMBER')
 OR has_schema_privilege('mikrotik_manager','public','CREATE')
 OR has_database_privilege('mikrotik_manager',current_database(),'CREATE')
 OR has_function_privilege('mikrotik_manager','public.mkm_gateway_recover_offline(bigint[],text)','EXECUTE')
 THEN RAISE EXCEPTION 'API retains administrative authority'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
               WHERE n.nspname='public' AND p.proname='mkm_gateway_recover_offline'
                 AND p.proowner='mkm_primary_owner'::regrole)
 THEN RAISE EXCEPTION 'Recovery owner mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM pg_auth_members WHERE roleid='mkm_primary_owner'::regrole)
 THEN RAISE EXCEPTION 'Unexpected owner membership'; END IF;
END $verify$;
\echo MKM_PRIMARY_OWNERSHIP_REHEARSAL_OK
ROLLBACK;
\echo MKM_PRIMARY_OWNERSHIP_ROLLED_BACK
