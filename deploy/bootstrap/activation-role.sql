BEGIN;
GRANT EXECUTE ON FUNCTION public.mkm_activation_transport_allowed(BIGINT,TEXT) TO mkm_monitor_transport;
DO $$ BEGIN
    IF has_any_column_privilege('mkm_monitor_transport','public.provisioning_bootstrap_credentials','SELECT')
        OR has_any_column_privilege('mkm_monitor_transport','public.provisioning_bootstrap_csrs','SELECT')
        OR has_any_column_privilege('mkm_monitor_transport','public.provisioning_activations','INSERT')
    THEN RAISE EXCEPTION 'Privilégios PUBLIC incompatíveis com ativação'; END IF;
END $$;
COMMIT;
