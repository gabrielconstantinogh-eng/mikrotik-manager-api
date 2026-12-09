BEGIN;
CREATE TABLE provisioning_certificates (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    reservation_id BIGINT NOT NULL REFERENCES provisioning_reservations(id) ON DELETE RESTRICT,
    csr_sha256 CHAR(64) NOT NULL UNIQUE CHECK (csr_sha256 ~ '^[0-9a-f]{64}$'),
    spki_sha256 CHAR(64) NOT NULL UNIQUE CHECK (spki_sha256 ~ '^[0-9a-f]{64}$'),
    fingerprint_sha256 CHAR(64) NOT NULL UNIQUE CHECK (fingerprint_sha256 ~ '^[0-9a-f]{64}$'),
    serial_hex VARCHAR(40) NOT NULL UNIQUE CHECK (serial_hex ~ '^[0-9a-f]{1,40}$'),
    certificate_pem TEXT NOT NULL CHECK (length(certificate_pem) BETWEEN 100 AND 16384),
    not_before TIMESTAMPTZ NOT NULL,
    not_after TIMESTAMPTZ NOT NULL CHECK (not_after > not_before),
    issued_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    revoked_at TIMESTAMPTZ,
    revoked_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_provisioning_certificates_reservation
    ON provisioning_certificates(reservation_id,not_after DESC);
INSERT INTO schema_migrations(version) VALUES ('012_provisioning_certificates.sql');
COMMIT;
