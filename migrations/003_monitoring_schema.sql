
BEGIN;

-- =========================================================
-- CONFIGURAÇÕES DE MONITORAMENTO
-- =========================================================

CREATE TABLE monitoring_settings (
    equipment_id BIGINT PRIMARY KEY
        REFERENCES equipments(id) ON DELETE CASCADE,

    enabled BOOLEAN NOT NULL DEFAULT FALSE,

    rest_port INTEGER NOT NULL DEFAULT 8443,
    username VARCHAR(150) NOT NULL DEFAULT 'mkmanager-monitor',

    password_ciphertext BYTEA,
    password_nonce BYTEA,
    password_auth_tag BYTEA,

    resource_interval_seconds INTEGER NOT NULL DEFAULT 30,
    interface_interval_seconds INTEGER NOT NULL DEFAULT 30,
    link_interval_seconds INTEGER NOT NULL DEFAULT 30,
    wireguard_interval_seconds INTEGER NOT NULL DEFAULT 60,

    status VARCHAR(30) NOT NULL DEFAULT 'unknown',

    last_check_at TIMESTAMPTZ,
    last_success_at TIMESTAMPTZ,
    last_error TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT monitoring_settings_valid_port
        CHECK (rest_port BETWEEN 1 AND 65535),

    CONSTRAINT monitoring_settings_valid_username
        CHECK (LENGTH(TRIM(username)) > 0),

    CONSTRAINT monitoring_settings_valid_intervals
        CHECK (
            resource_interval_seconds >= 10
            AND interface_interval_seconds >= 10
            AND link_interval_seconds >= 10
            AND wireguard_interval_seconds >= 10
        ),

    CONSTRAINT monitoring_settings_valid_status
        CHECK (
            status IN (
                'unknown',
                'online',
                'offline',
                'auth_error',
                'tls_error',
                'api_error'
            )
        ),

    CONSTRAINT monitoring_settings_valid_encryption
        CHECK (
            (
                password_ciphertext IS NULL
                AND password_nonce IS NULL
                AND password_auth_tag IS NULL
            )
            OR
            (
                password_ciphertext IS NOT NULL
                AND OCTET_LENGTH(password_ciphertext) > 0
                AND password_nonce IS NOT NULL
                AND OCTET_LENGTH(password_nonce) = 12
                AND password_auth_tag IS NOT NULL
                AND OCTET_LENGTH(password_auth_tag) = 16
            )
        ),

    CONSTRAINT monitoring_settings_enabled_credentials
        CHECK (
            NOT enabled
            OR password_ciphertext IS NOT NULL
        )
);

CREATE INDEX idx_monitoring_settings_enabled
    ON monitoring_settings (equipment_id)
    WHERE enabled = TRUE;


-- =========================================================
-- INTERFACES DESCOBERTAS AUTOMATICAMENTE
-- =========================================================

CREATE TABLE monitoring_interfaces (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    equipment_id BIGINT NOT NULL
        REFERENCES equipments(id) ON DELETE CASCADE,

    routeros_id VARCHAR(50) NOT NULL,

    name VARCHAR(255) NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    type VARCHAR(100) NOT NULL,

    classification VARCHAR(30) NOT NULL DEFAULT 'unclassified',

    running BOOLEAN NOT NULL DEFAULT FALSE,
    disabled BOOLEAN NOT NULL DEFAULT FALSE,
    present BOOLEAN NOT NULL DEFAULT TRUE,

    alerts_enabled BOOLEAN NOT NULL DEFAULT FALSE,

    rx_bytes NUMERIC(20, 0),
    tx_bytes NUMERIC(20, 0),

    rx_errors NUMERIC(20, 0),
    tx_errors NUMERIC(20, 0),

    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT monitoring_interfaces_unique
        UNIQUE (equipment_id, routeros_id),

    CONSTRAINT monitoring_interfaces_equipment_identity
        UNIQUE (equipment_id, id),

    CONSTRAINT monitoring_interfaces_valid_classification
        CHECK (
            classification IN (
                'unclassified',
                'wan_primary',
                'wan_secondary',
                'lan',
                'vlan',
                'wireguard',
                'other'
            )
        ),

    CONSTRAINT monitoring_interfaces_valid_counters
        CHECK (
            rx_bytes >= 0
            AND tx_bytes >= 0
            AND rx_errors >= 0
            AND tx_errors >= 0
        )
);

CREATE INDEX idx_monitoring_interfaces_equipment
    ON monitoring_interfaces (equipment_id);

CREATE INDEX idx_monitoring_interfaces_classification
    ON monitoring_interfaces (equipment_id, classification);


-- =========================================================
-- HISTÓRICO DE MÉTRICAS
-- =========================================================

CREATE TABLE monitoring_metrics (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    equipment_id BIGINT NOT NULL
        REFERENCES equipments(id) ON DELETE CASCADE,

    interface_id BIGINT,

    metric_type VARCHAR(50) NOT NULL,
    value DOUBLE PRECISION NOT NULL,
    unit VARCHAR(30) NOT NULL,

    collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT monitoring_metrics_interface_fk
        FOREIGN KEY (equipment_id, interface_id)
        REFERENCES monitoring_interfaces (equipment_id, id)
        ON DELETE CASCADE,

    CONSTRAINT monitoring_metrics_type_not_empty
        CHECK (LENGTH(TRIM(metric_type)) > 0)
);

CREATE INDEX idx_monitoring_metrics_equipment
    ON monitoring_metrics (
        equipment_id,
        metric_type,
        collected_at DESC
    );

CREATE INDEX idx_monitoring_metrics_interface
    ON monitoring_metrics (
        interface_id,
        metric_type,
        collected_at DESC
    )
    WHERE interface_id IS NOT NULL;

CREATE INDEX idx_monitoring_metrics_retention
    ON monitoring_metrics (collected_at);


-- =========================================================
-- HISTÓRICO DE EVENTOS
-- =========================================================

CREATE TABLE monitoring_events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    equipment_id BIGINT NOT NULL
        REFERENCES equipments(id) ON DELETE CASCADE,

    interface_id BIGINT,

    event_type VARCHAR(50) NOT NULL,

    severity VARCHAR(20) NOT NULL DEFAULT 'info',

    message TEXT NOT NULL,

    details JSONB NOT NULL DEFAULT '{}'::JSONB,

    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT monitoring_events_interface_fk
        FOREIGN KEY (equipment_id, interface_id)
        REFERENCES monitoring_interfaces (equipment_id, id)
        ON DELETE CASCADE,

    CONSTRAINT monitoring_events_valid_severity
        CHECK (
            severity IN (
                'info',
                'warning',
                'critical'
            )
        ),

    CONSTRAINT monitoring_events_valid_resolution
        CHECK (
            resolved_at IS NULL
            OR resolved_at >= started_at
        )
);

CREATE INDEX idx_monitoring_events_equipment
    ON monitoring_events (equipment_id, started_at DESC);

CREATE INDEX idx_monitoring_events_interface
    ON monitoring_events (interface_id, started_at DESC);

CREATE INDEX idx_monitoring_events_unresolved
    ON monitoring_events (equipment_id, event_type)
    WHERE resolved_at IS NULL;


-- =========================================================
-- TRIGGERS DE ATUALIZAÇÃO
-- =========================================================

CREATE TRIGGER trg_monitoring_settings_updated_at
BEFORE UPDATE ON monitoring_settings
FOR EACH ROW
EXECUTE FUNCTION update_updated_at();

CREATE TRIGGER trg_monitoring_interfaces_updated_at
BEFORE UPDATE ON monitoring_interfaces
FOR EACH ROW
EXECUTE FUNCTION update_updated_at();


-- =========================================================
-- REGISTRO DA MIGRATION
-- =========================================================

INSERT INTO schema_migrations (version)
VALUES ('003_monitoring_schema.sql');

COMMIT;
