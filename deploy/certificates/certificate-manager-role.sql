-- Run as DBA after migration 012, in the intended database only.
BEGIN;
CREATE ROLE mkm_certificate_manager LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
    NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO mkm_certificate_manager;
GRANT SELECT(id,address,state) ON public.provisioning_reservations TO mkm_certificate_manager;
GRANT SELECT(reservation_id,desired_state,observed_state) ON public.provisioning_wireguard_peers TO mkm_certificate_manager;
GRANT SELECT(address,enabled) ON public.provisioning_address_pool TO mkm_certificate_manager;
GRANT SELECT ON public.provisioning_certificates TO mkm_certificate_manager;
GRANT INSERT(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,
    certificate_pem,not_before,not_after,issued_by),
    UPDATE(revoked_at,revoked_by) ON public.provisioning_certificates TO mkm_certificate_manager;
GRANT INSERT(actor_user_id,action,entity_type,entity_id,details) ON public.audit_logs TO mkm_certificate_manager;
DO $$
BEGIN
    IF has_schema_privilege('mkm_certificate_manager','public','CREATE')
        OR has_column_privilege('mkm_certificate_manager','public.provisioning_reservations','token_hash','SELECT')
        OR has_table_privilege('mkm_certificate_manager','public.users','SELECT')
        OR has_any_column_privilege('mkm_certificate_manager','public.equipments','SELECT')
        OR has_any_column_privilege('mkm_certificate_manager','public.monitoring_settings','SELECT')
        OR has_any_column_privilege('mkm_certificate_manager','public.provisioning_wireguard_peers','UPDATE')
        OR has_column_privilege('mkm_certificate_manager','public.provisioning_certificates','certificate_pem','UPDATE')
        OR has_table_privilege('mkm_certificate_manager','public.provisioning_certificates','DELETE')
    THEN RAISE EXCEPTION 'Privilégios PUBLIC incompatíveis com Certificate Manager';
    END IF;
END $$;
COMMIT;
