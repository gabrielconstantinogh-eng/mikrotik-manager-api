BEGIN;

-- Binding is created only by the future internal activation transaction.
-- Existing manual equipment remains on the legacy network.
ALTER TABLE equipments ADD COLUMN provisioning_reservation_id BIGINT
    UNIQUE REFERENCES provisioning_reservations(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION guard_provisioning_reserved_host()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW.provisioning_reservation_id IS DISTINCT FROM OLD.provisioning_reservation_id THEN
            RAISE EXCEPTION 'Vínculo de provisionamento imutável.' USING ERRCODE = '23514';
        END IF;
        IF trim(NEW.host) = trim(OLD.host) THEN RETURN NEW; END IF;
        IF OLD.provisioning_reservation_id IS NOT NULL THEN
            RAISE EXCEPTION 'Host gerenciado não pode ser alterado.'
                USING ERRCODE = '23505', CONSTRAINT = 'equipments_provisioning_reserved_host';
        END IF;
    END IF;

    IF NEW.provisioning_reservation_id IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1 FROM provisioning_reservations r
            JOIN provisioning_wireguard_peers w ON w.reservation_id = r.id
            JOIN provisioning_address_pool p ON p.address = r.address
            WHERE r.id = NEW.provisioning_reservation_id AND host(r.address) = NEW.host
              AND r.state = 'key_received' AND w.desired_state = 'present'
              AND w.observed_state = 'installed' AND p.enabled
        ) THEN
            RAISE EXCEPTION 'Vínculo de provisionamento inválido.'
                USING ERRCODE = '23505', CONSTRAINT = 'equipments_provisioning_reserved_host';
        END IF;
    ELSIF EXISTS (
        SELECT 1 FROM provisioning_reservations p
        WHERE p.state IN ('reserved', 'key_received') AND host(p.address) = trim(NEW.host)
    ) THEN
        RAISE EXCEPTION 'Endereço reservado para provisionamento.'
            USING ERRCODE = '23505', CONSTRAINT = 'equipments_provisioning_reserved_host';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER trg_equipments_provisioning_host ON equipments;
CREATE TRIGGER trg_equipments_provisioning_host
BEFORE INSERT OR UPDATE OF host, provisioning_reservation_id ON equipments
FOR EACH ROW EXECUTE FUNCTION guard_provisioning_reserved_host();

INSERT INTO schema_migrations (version) VALUES ('011_monitoring_isolated_transport.sql');
COMMIT;
