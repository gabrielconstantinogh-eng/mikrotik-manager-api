
BEGIN;

-- Impede execução concorrente da retenção
-- durante a alteração estrutural.

SELECT pg_advisory_xact_lock(704005::BIGINT);


-- ==================================================
-- MÉTRICAS BRUTAS
-- ==================================================

ALTER TABLE monitoring_metrics
    ADD COLUMN peer_id BIGINT;

ALTER TABLE monitoring_metrics
    ADD CONSTRAINT monitoring_metric_peer_interface_check
    CHECK (
        peer_id IS NULL
        OR interface_id IS NOT NULL
    );

ALTER TABLE monitoring_metrics
    ADD CONSTRAINT monitoring_metric_peer_fk
    FOREIGN KEY (
        equipment_id,
        interface_id,
        peer_id
    )
    REFERENCES monitoring_wireguard_peers (
        equipment_id,
        interface_id,
        id
    )
    ON DELETE CASCADE;

CREATE INDEX idx_monitoring_metrics_peer
    ON monitoring_metrics (
        peer_id,
        metric_type,
        collected_at DESC
    )
    WHERE peer_id IS NOT NULL;


-- ==================================================
-- MÉTRICAS CONSOLIDADAS
-- ==================================================

ALTER TABLE monitoring_metric_rollups
    ADD COLUMN peer_id BIGINT;

ALTER TABLE monitoring_metric_rollups
    ADD CONSTRAINT metric_rollup_peer_interface_check
    CHECK (
        peer_id IS NULL
        OR interface_id IS NOT NULL
    );

ALTER TABLE monitoring_metric_rollups
    ADD CONSTRAINT metric_rollup_peer_fk
    FOREIGN KEY (
        equipment_id,
        interface_id,
        peer_id
    )
    REFERENCES monitoring_wireguard_peers (
        equipment_id,
        interface_id,
        id
    )
    ON DELETE CASCADE;


-- ==================================================
-- IDENTIDADE DAS AGREGAÇÕES
-- ==================================================

DROP INDEX uq_metric_rollup_equipment;

DROP INDEX uq_metric_rollup_interface;


-- Métricas exclusivas do equipamento.

CREATE UNIQUE INDEX uq_metric_rollup_equipment
    ON monitoring_metric_rollups (
        equipment_id,
        metric_type,
        unit,
        resolution_seconds,
        bucket_start
    )
    WHERE interface_id IS NULL;


-- Métricas exclusivas da interface.

CREATE UNIQUE INDEX uq_metric_rollup_interface
    ON monitoring_metric_rollups (
        equipment_id,
        interface_id,
        metric_type,
        unit,
        resolution_seconds,
        bucket_start
    )
    WHERE interface_id IS NOT NULL
      AND peer_id IS NULL;


-- Métricas exclusivas do peer WireGuard.

CREATE UNIQUE INDEX uq_metric_rollup_peer
    ON monitoring_metric_rollups (
        equipment_id,
        interface_id,
        peer_id,
        metric_type,
        unit,
        resolution_seconds,
        bucket_start
    )
    WHERE peer_id IS NOT NULL;


-- Índice para consultas de histórico do peer.

CREATE INDEX idx_metric_rollups_peer
    ON monitoring_metric_rollups (
        peer_id,
        metric_type,
        resolution_seconds,
        bucket_start DESC
    )
    WHERE peer_id IS NOT NULL;


-- Registro da migration.

INSERT INTO schema_migrations (version)
VALUES ('007_monitoring_peer_metrics.sql');

COMMIT;