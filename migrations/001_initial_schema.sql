BEGIN;

-- Controle das migrations executadas
CREATE TABLE schema_migrations (
    version VARCHAR(100) PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Usuários do Mikrotik Manager
CREATE TABLE users (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username VARCHAR(50) NOT NULL,
    password_hash TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_login_at TIMESTAMPTZ,

    CONSTRAINT users_username_not_empty
        CHECK (LENGTH(TRIM(username)) > 0)
);

CREATE UNIQUE INDEX idx_users_username
    ON users (LOWER(username));

-- Equipamentos MikroTik
CREATE TABLE equipments (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    host VARCHAR(255) NOT NULL,
    port INTEGER NOT NULL DEFAULT 8291,
    username VARCHAR(150) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    favorite BOOLEAN NOT NULL DEFAULT FALSE,

    password_ciphertext BYTEA,
    password_nonce BYTEA,
    password_auth_tag BYTEA,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT equipments_name_not_empty
        CHECK (LENGTH(TRIM(name)) > 0),

    CONSTRAINT equipments_host_not_empty
        CHECK (LENGTH(TRIM(host)) > 0),

    CONSTRAINT equipments_username_not_empty
        CHECK (LENGTH(TRIM(username)) > 0),

    CONSTRAINT equipments_valid_port
        CHECK (port BETWEEN 1 AND 65535),

    CONSTRAINT equipments_valid_encryption
        CHECK (
            (
                password_ciphertext IS NULL
                AND password_nonce IS NULL
                AND password_auth_tag IS NULL
            )
            OR
            (
                password_ciphertext IS NOT NULL
                AND password_nonce IS NOT NULL
                AND OCTET_LENGTH(password_nonce) = 12
                AND password_auth_tag IS NOT NULL
                AND OCTET_LENGTH(password_auth_tag) = 16
            )
        )
);

CREATE INDEX idx_equipments_name
    ON equipments (LOWER(name));

CREATE INDEX idx_equipments_favorites
    ON equipments (favorite DESC, LOWER(name));

-- Histórico de auditoria
CREATE TABLE audit_logs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    actor_user_id BIGINT
        REFERENCES users(id) ON DELETE SET NULL,

    action VARCHAR(100) NOT NULL,
    entity_type VARCHAR(50) NOT NULL,
    entity_id BIGINT,

    details JSONB NOT NULL DEFAULT '{}'::JSONB,
    ip_address INET,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT audit_action_not_empty
        CHECK (LENGTH(TRIM(action)) > 0),

    CONSTRAINT audit_entity_type_not_empty
        CHECK (LENGTH(TRIM(entity_type)) > 0)
);

CREATE INDEX idx_audit_logs_actor
    ON audit_logs (actor_user_id);

CREATE INDEX idx_audit_logs_entity
    ON audit_logs (entity_type, entity_id);

CREATE INDEX idx_audit_logs_created_at
    ON audit_logs (created_at DESC);

-- Atualização automática do campo updated_at
CREATE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_updated_at
BEFORE UPDATE ON users
FOR EACH ROW
EXECUTE FUNCTION update_updated_at();

CREATE TRIGGER trg_equipments_updated_at
BEFORE UPDATE ON equipments
FOR EACH ROW
EXECUTE FUNCTION update_updated_at();

-- Registrar migration
INSERT INTO schema_migrations (version)
VALUES ('001_initial_schema.sql');

COMMIT;
