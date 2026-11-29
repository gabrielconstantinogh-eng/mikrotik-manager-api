
BEGIN;

CREATE TABLE user_sessions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    refresh_token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT user_sessions_token_hash_not_empty
        CHECK (LENGTH(TRIM(refresh_token_hash)) > 0)
);

CREATE INDEX idx_user_sessions_user_id
    ON user_sessions (user_id);

CREATE INDEX idx_user_sessions_active
    ON user_sessions (expires_at)
    WHERE revoked_at IS NULL;

INSERT INTO schema_migrations (version)
VALUES ('002_user_sessions.sql');

COMMIT;
