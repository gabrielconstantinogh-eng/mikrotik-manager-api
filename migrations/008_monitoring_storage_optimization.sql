BEGIN;

SELECT pg_advisory_xact_lock(704005::BIGINT);

ALTER TABLE monitoring_settings
    ALTER COLUMN resource_interval_seconds SET DEFAULT 60;

CREATE TABLE monitoring_resource_latest (
    equipment_id BIGINT NOT NULL
        REFERENCES equipments(id) ON DELETE CASCADE,
    metric_type VARCHAR(50) NOT NULL,
    value DOUBLE PRECISION NOT NULL,
    unit VARCHAR(30) NOT NULL,
    collected_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (equipment_id, metric_type),
    CHECK (metric_type IN (
        'memory_total', 'memory_free', 'memory_used',
        'disk_total', 'disk_free', 'disk_used'
    )),
    CHECK (value >= 0 AND value < 'Infinity'::DOUBLE PRECISION),
    CHECK (unit = 'bytes')
) WITH (fillfactor = 80);

INSERT INTO monitoring_resource_latest (
    equipment_id, metric_type, value, unit, collected_at
)
SELECT DISTINCT ON (equipment_id, metric_type)
    equipment_id, metric_type, value, unit, collected_at
FROM monitoring_metrics
WHERE interface_id IS NULL
  AND peer_id IS NULL
  AND metric_type IN (
      'memory_total', 'memory_free', 'memory_used',
      'disk_total', 'disk_free', 'disk_used'
  )
  AND unit = 'bytes'
  AND value >= 0
  AND value < 'Infinity'::DOUBLE PRECISION
  AND collected_at <= statement_timestamp()
ORDER BY equipment_id, metric_type, collected_at DESC, id DESC;

-- Supports point/history lookups and cascade checks on both composite FKs.
CREATE INDEX idx_monitoring_metrics_scope_latest
    ON monitoring_metrics (
        equipment_id, interface_id, peer_id, metric_type,
        collected_at DESC, id DESC
    );

DROP INDEX idx_monitoring_metrics_equipment;
DROP INDEX idx_monitoring_metrics_interface;
DROP INDEX idx_monitoring_metrics_peer;

INSERT INTO schema_migrations (version)
VALUES ('008_monitoring_storage_optimization.sql');

COMMIT;
