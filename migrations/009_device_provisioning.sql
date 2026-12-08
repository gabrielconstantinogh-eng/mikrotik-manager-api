BEGIN;

-- Pool deliberately empty. Only addresses checked against the real hub
-- and reserved infrastructure may be inserted by an operator.
CREATE TABLE provisioning_address_pool (
    address INET PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (family(address) = 4 AND masklen(address) = 32
        AND address >= '10.10.0.4'::INET
        AND address <= '10.10.0.254'::INET)
);

CREATE TABLE provisioning_reservations (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    address INET NOT NULL REFERENCES provisioning_address_pool(address),
    name VARCHAR(150) NOT NULL CHECK (length(trim(name)) > 0),
    description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
    created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    state VARCHAR(30) NOT NULL DEFAULT 'reserved',
    token_hash BYTEA UNIQUE,
    token_expires_at TIMESTAMPTZ NOT NULL,
    public_key VARCHAR(44) UNIQUE,
    key_received_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (token_hash IS NULL OR octet_length(token_hash) = 32),
    CHECK (token_expires_at > created_at),
    CHECK (
        (state = 'reserved' AND token_hash IS NOT NULL
            AND public_key IS NULL AND key_received_at IS NULL AND cancelled_at IS NULL)
        OR (state = 'key_received' AND token_hash IS NULL
            AND public_key IS NOT NULL AND key_received_at IS NOT NULL AND cancelled_at IS NULL)
        OR (state = 'cancelled' AND token_hash IS NULL
            AND public_key IS NULL AND key_received_at IS NULL AND cancelled_at IS NOT NULL)
    )
);

-- Expiration invalidates the token, not the address lease. An operator
-- must explicitly cancel an unused reservation before reuse.
CREATE UNIQUE INDEX idx_provisioning_active_address
    ON provisioning_reservations(address)
    WHERE state IN ('reserved', 'key_received');

CREATE INDEX idx_provisioning_created
    ON provisioning_reservations(id DESC);

CREATE TRIGGER trg_provisioning_updated_at
BEFORE UPDATE ON provisioning_reservations
FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Existing manual CRUD must not take a reserved management address.
-- Reservation creation locks equipments in SHARE ROW EXCLUSIVE mode
-- before reading it, serializing against INSERT/UPDATE/DELETE.
-- Existing equipment rows are not changed by this migration.
CREATE FUNCTION guard_provisioning_reserved_host()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF trim(NEW.host) = trim(OLD.host) THEN
            RETURN NEW;
        END IF;
    END IF;
    IF EXISTS (
        SELECT 1 FROM provisioning_reservations p
        WHERE p.state IN ('reserved', 'key_received')
          AND host(p.address) = trim(NEW.host)
    ) THEN
        RAISE EXCEPTION 'Endereço reservado para provisionamento.'
            USING ERRCODE = '23505', CONSTRAINT = 'equipments_provisioning_reserved_host';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_equipments_provisioning_host
BEFORE INSERT OR UPDATE OF host ON equipments
FOR EACH ROW EXECUTE FUNCTION guard_provisioning_reserved_host();

INSERT INTO schema_migrations (version)
VALUES ('009_device_provisioning.sql');

COMMIT;
