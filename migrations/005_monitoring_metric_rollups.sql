
BEGIN;

CREATE TABLE monitoring_metric_rollups (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    equipment_id BIGINT NOT NULL
        REFERENCES equipments(id)
        ON DELETE CASCADE,

    interface_id BIGINT,

    metric_type VARCHAR(50) NOT NULL,

    unit VARCHAR(30) NOT NULL,

    resolution_seconds INTEGER NOT NULL,

    bucket_start TIMESTAMPTZ NOT NULL,

    sample_count BIGINT NOT NULL,

    value_sum DOUBLE PRECISION NOT NULL,

    value_min DOUBLE PRECISION NOT NULL,

    value_max DOUBLE PRECISION NOT NULL,

    first_sample_at TIMESTAMPTZ NOT NULL,

    last_sample_at TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT metric_rollup_interface_fk
        FOREIGN KEY (
            equipment_id,
            interface_id
        )
        REFERENCES monitoring_interfaces (
            equipment_id,
            id
        )
        ON DELETE CASCADE,

    CONSTRAINT metric_rollup_resolution_check
        CHECK (
            resolution_seconds IN (300, 3600)
        ),

    CONSTRAINT metric_rollup_count_check
        CHECK (
            sample_count > 0
        ),

    CONSTRAINT metric_rollup_type_check
        CHECK (
            LENGTH(TRIM(metric_type)) > 0
        ),

    CONSTRAINT metric_rollup_unit_check
        CHECK (
            LENGTH(TRIM(unit)) > 0
        ),

    CONSTRAINT metric_rollup_values_check
        CHECK (
            value_min <= value_max
        ),

    CONSTRAINT metric_rollup_finite_values_check
        CHECK (
            value_sum > '-Infinity'::DOUBLE PRECISION
            AND value_sum < 'Infinity'::DOUBLE PRECISION

            AND value_min > '-Infinity'::DOUBLE PRECISION
            AND value_min < 'Infinity'::DOUBLE PRECISION

            AND value_max > '-Infinity'::DOUBLE PRECISION
            AND value_max < 'Infinity'::DOUBLE PRECISION
        ),

    CONSTRAINT metric_rollup_bucket_alignment_check
        CHECK (
            MOD(
                EXTRACT(EPOCH FROM bucket_start),
                resolution_seconds
            ) = 0
        ),

    CONSTRAINT metric_rollup_sample_dates_check
        CHECK (
            first_sample_at <= last_sample_at

            AND first_sample_at >= bucket_start

            AND last_sample_at <
                bucket_start +
                resolution_seconds * INTERVAL '1 second'
        )
);


-- Agregações de métricas do equipamento.
-- Exemplo: CPU, memória, armazenamento e uptime.

CREATE UNIQUE INDEX uq_metric_rollup_equipment
    ON monitoring_metric_rollups (
        equipment_id,
        metric_type,
        unit,
        resolution_seconds,
        bucket_start
    )
    WHERE interface_id IS NULL;


-- Agregações de métricas de interfaces.
-- Exemplo: tráfego, latência e perda de pacotes.

CREATE UNIQUE INDEX uq_metric_rollup_interface
    ON monitoring_metric_rollups (
        equipment_id,
        interface_id,
        metric_type,
        unit,
        resolution_seconds,
        bucket_start
    )
    WHERE interface_id IS NOT NULL;


-- Índice para processamento da retenção.

CREATE INDEX idx_metric_rollup_retention
    ON monitoring_metric_rollups (
        resolution_seconds,
        bucket_start
    );


-- Atualização automática do timestamp.

CREATE TRIGGER trg_monitoring_metric_rollups_updated_at
    BEFORE UPDATE ON monitoring_metric_rollups
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at();


-- Registro da migration.

INSERT INTO schema_migrations (version)
VALUES ('005_monitoring_metric_rollups.sql');

COMMIT;
