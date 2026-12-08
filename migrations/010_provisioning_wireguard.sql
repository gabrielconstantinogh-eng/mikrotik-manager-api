BEGIN;

CREATE TABLE provisioning_wireguard_peers (
    reservation_id BIGINT PRIMARY KEY REFERENCES provisioning_reservations(id) ON DELETE RESTRICT,
    desired_state VARCHAR(10) NOT NULL DEFAULT 'present'
        CHECK (desired_state IN ('present', 'absent')),
    observed_state VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (observed_state IN ('pending', 'installed', 'absent', 'conflict', 'blocked', 'error')),
    claimed_at TIMESTAMPTZ,
    observed_at TIMESTAMPTZ,
    error_code VARCHAR(60),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_provisioning_wireguard_updated_at
BEFORE UPDATE ON provisioning_wireguard_peers
FOR EACH ROW EXECUTE FUNCTION update_updated_at();

INSERT INTO schema_migrations (version) VALUES ('010_provisioning_wireguard.sql');

COMMIT;
