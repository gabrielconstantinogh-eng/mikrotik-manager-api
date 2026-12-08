-- Execute once as DBA in the intended database, AFTER migration 010.
-- Deliberately fails if this role already exists; review, do not overwrite.
BEGIN;
CREATE ROLE mkm_wireguard_agent LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
    NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO mkm_wireguard_agent;
GRANT SELECT (id,address,public_key,state) ON public.provisioning_reservations TO mkm_wireguard_agent;
GRANT SELECT (address,enabled) ON public.provisioning_address_pool TO mkm_wireguard_agent;
GRANT SELECT (reservation_id,desired_state,claimed_at),
    UPDATE (claimed_at,observed_state,error_code,observed_at)
    ON public.provisioning_wireguard_peers TO mkm_wireguard_agent;

-- Reject unexpectedly permissive inherited PUBLIC privileges.
DO $$
BEGIN
    IF has_schema_privilege('mkm_wireguard_agent','public','CREATE')
        OR has_column_privilege('mkm_wireguard_agent','public.provisioning_reservations','token_hash','SELECT')
        OR has_table_privilege('mkm_wireguard_agent','public.equipments','SELECT')
        OR has_table_privilege('mkm_wireguard_agent','public.users','SELECT')
        OR has_column_privilege('mkm_wireguard_agent','public.provisioning_wireguard_peers','desired_state','UPDATE')
        OR has_table_privilege('mkm_wireguard_agent','public.provisioning_wireguard_peers','INSERT')
        OR has_table_privilege('mkm_wireguard_agent','public.provisioning_wireguard_peers','DELETE')
    THEN RAISE EXCEPTION 'Privilégios PUBLIC incompatíveis com o agente';
    END IF;
END $$;
COMMIT;
