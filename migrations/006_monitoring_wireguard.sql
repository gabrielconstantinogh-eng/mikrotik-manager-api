
BEGIN;

CREATE TABLE monitoring_wireguard_peers (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    equipment_id BIGINT NOT NULL
        REFERENCES equipments(id)
        ON DELETE CASCADE,

    interface_id BIGINT NOT NULL,

    routeros_id VARCHAR(50) NOT NULL,

    public_key VARCHAR(100) NOT NULL,

    name VARCHAR(255) NOT NULL DEFAULT '',

    comment TEXT NOT NULL DEFAULT '',

    allowed_addresses TEXT[] NOT NULL
        DEFAULT ARRAY[]::TEXT[],

    endpoint_address VARCHAR(255),

    endpoint_port INTEGER,

    current_endpoint_address VARCHAR(255),

    current_endpoint_port INTEGER,

    persistent_keepalive_seconds INTEGER,

    last_handshake_at TIMESTAMPTZ,

    handshake_age_seconds BIGINT,

    rx_bytes NUMERIC(20, 0),

    tx_bytes NUMERIC(20, 0),

    disabled BOOLEAN NOT NULL DEFAULT FALSE,

    present BOOLEAN NOT NULL DEFAULT TRUE,

    alerts_enabled BOOLEAN NOT NULL DEFAULT FALSE,

    status VARCHAR(30) NOT NULL DEFAULT 'unknown',

    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT wireguard_peer_interface_fk
        FOREIGN KEY (
            equipment_id,
            interface_id
        )
        REFERENCES monitoring_interfaces (
            equipment_id,
            id
        )
        ON DELETE CASCADE,

    CONSTRAINT wireguard_peer_identity_unique
        UNIQUE (
            equipment_id,
            interface_id,
            public_key
        ),

    CONSTRAINT wireguard_peer_reference_unique
        UNIQUE (
            equipment_id,
            interface_id,
            id
        ),

    CONSTRAINT wireguard_peer_status_check
        CHECK (
            status IN (
                'active',
                'stale',
                'never_connected',
                'disabled',
                'unknown'
            )
        ),

    CONSTRAINT wireguard_peer_endpoint_port_check
        CHECK (
            endpoint_port BETWEEN 1 AND 65535
        ),

    CONSTRAINT wireguard_peer_current_port_check
        CHECK (
            current_endpoint_port BETWEEN 1 AND 65535
        ),

    CONSTRAINT wireguard_peer_keepalive_check
        CHECK (
            persistent_keepalive_seconds >= 0
        ),

    CONSTRAINT wireguard_peer_handshake_age_check
        CHECK (
            handshake_age_seconds >= 0
        ),

    CONSTRAINT wireguard_peer_rx_check
        CHECK (
            rx_bytes >= 0
        ),

    CONSTRAINT wireguard_peer_tx_check
        CHECK (
            tx_bytes >= 0
        ),

    CONSTRAINT wireguard_peer_public_key_check
        CHECK (
            LENGTH(TRIM(public_key)) > 0
        ),

    CONSTRAINT wireguard_peer_routeros_id_check
        CHECK (
            LENGTH(TRIM(routeros_id)) > 0
        )
);


-- Índices para consultas e descoberta.

CREATE INDEX idx_wireguard_peers_equipment
    ON monitoring_wireguard_peers (
        equipment_id
    );

CREATE INDEX idx_wireguard_peers_interface
    ON monitoring_wireguard_peers (
        interface_id
    );

CREATE INDEX idx_wireguard_peers_status
    ON monitoring_wireguard_peers (
        equipment_id,
        status
    )
    WHERE present = TRUE;


-- Atualização automática de timestamps.

CREATE TRIGGER trg_monitoring_wireguard_peers_updated_at
    BEFORE UPDATE ON monitoring_wireguard_peers
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at();


-- Registro da migration.

INSERT INTO schema_migrations (version)
VALUES ('006_monitoring_wireguard.sql');

COMMIT;
