BEGIN;
CREATE ROLE mkm_monitor_transport LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
    NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO mkm_monitor_transport;
GRANT SELECT (id,host,provisioning_reservation_id) ON public.equipments TO mkm_monitor_transport;
GRANT SELECT (equipment_id,enabled,rest_port) ON public.monitoring_settings TO mkm_monitor_transport;
GRANT SELECT (id,address,state) ON public.provisioning_reservations TO mkm_monitor_transport;
GRANT SELECT (reservation_id,desired_state,observed_state) ON public.provisioning_wireguard_peers TO mkm_monitor_transport;
GRANT SELECT (address,enabled) ON public.provisioning_address_pool TO mkm_monitor_transport;
DO $$
BEGIN
    IF has_schema_privilege('mkm_monitor_transport','public','CREATE')
        OR has_column_privilege('mkm_monitor_transport','public.monitoring_settings','password_ciphertext','SELECT')
        OR has_column_privilege('mkm_monitor_transport','public.equipments','password_ciphertext','SELECT')
        OR has_column_privilege('mkm_monitor_transport','public.provisioning_reservations','token_hash','SELECT')
        OR has_table_privilege('mkm_monitor_transport','public.users','SELECT')
        OR has_any_column_privilege('mkm_monitor_transport','public.provisioning_wireguard_peers','UPDATE')
    THEN RAISE EXCEPTION 'Privilégios PUBLIC incompatíveis com transporte';
    END IF;
END $$;
COMMIT;
