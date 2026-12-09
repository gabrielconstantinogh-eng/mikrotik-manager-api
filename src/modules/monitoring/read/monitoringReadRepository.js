
const pool = require('../../../config/database');
const { lifecycleStatus, lifecycleJoins, operational } = require('../../provisioning/lifecycleRead');

const RESOURCE_METRICS = Object.freeze([
    'cpu_load',
    'memory_total',
    'memory_free',
    'memory_used',
    'memory_usage',
    'disk_total',
    'disk_free',
    'disk_used',
    'disk_usage',
    'uptime'
]);

const EQUIPMENT_SELECT = `
    SELECT
        e.id::TEXT AS equipment_id,
        e.name,
        e.host,
        e.description,
        e.favorite,
        ${lifecycleStatus} AS lifecycle_status,

        (s.equipment_id IS NOT NULL)
            AS configured,

        (COALESCE(s.enabled, FALSE) AND (${operational}))
            AS enabled,

        s.status AS reported_status,

        CASE
            WHEN NOT (${operational}) THEN 'disabled'
            WHEN s.equipment_id IS NULL
                THEN 'not_configured'

            WHEN NOT s.enabled
                THEN 'disabled'

            WHEN s.last_check_at IS NULL
                THEN 'unknown'

            WHEN s.last_check_at > statement_timestamp()
                THEN 'unknown'

            WHEN s.last_check_at <
                statement_timestamp() - make_interval(
                    secs => GREATEST(
                        30,
                        LEAST(
                            s.resource_interval_seconds,
                            s.interface_interval_seconds
                        )::DOUBLE PRECISION * 3
                    )
                )
                THEN 'unknown'

            WHEN s.status = 'online' AND (
                s.last_success_at IS NULL
                OR s.last_success_at > statement_timestamp()
                OR s.last_success_at <
                    statement_timestamp() - make_interval(
                        secs => GREATEST(
                            30,
                            LEAST(
                                s.resource_interval_seconds,
                                s.interface_interval_seconds
                            )::DOUBLE PRECISION * 3
                        )
                    )
            )
                THEN 'unknown'

            ELSE s.status
        END AS status,

        s.last_check_at,
        s.last_success_at,

        s.resource_interval_seconds,
        s.interface_interval_seconds,
        s.link_interval_seconds,
        s.wireguard_interval_seconds,

        statement_timestamp() AS as_of

    FROM equipments e

    LEFT JOIN monitoring_settings s
        ON s.equipment_id = e.id
    ${lifecycleJoins}
`;

function createMonitoringReadRepository(
    database = pool
) {
    async function getOverview({ limit, offset }) {
        const result = await database.query(`
            WITH equipment_state AS (
                ${EQUIPMENT_SELECT}
                WHERE ${operational}
            ),

            counts AS (
                SELECT
                    status,
                    COUNT(*)::INTEGER AS total
                FROM equipment_state
                GROUP BY status
            ),

            page AS (
                SELECT *
                FROM equipment_state
                ORDER BY equipment_id::BIGINT
                LIMIT $1 OFFSET $2
            )

            SELECT
                statement_timestamp() AS as_of,

                (
                    SELECT COUNT(*)::INTEGER
                    FROM equipment_state
                ) AS total,

                COALESCE(
                    (
                        SELECT jsonb_object_agg(
                            status,
                            total
                        )
                        FROM counts
                    ),
                    '{}'::JSONB
                ) AS counts,

                COALESCE(
                    (
                        SELECT jsonb_agg(
                            to_jsonb(page)
                            ORDER BY equipment_id::BIGINT
                        )
                        FROM page
                    ),
                    '[]'::JSONB
                ) AS items
        `, [limit, offset]);

        return result.rows[0];
    }

    async function getEquipment(id) {
        const result = await database.query(`
            ${EQUIPMENT_SELECT}
            WHERE e.id = $1::BIGINT
        `, [id]);

        return result.rows[0] ?? null;
    }

    async function getLatestResourceMetrics(
        id,
        asOf
    ) {
        const result = await database.query(`
            SELECT
                metric.metric_type,
                metric.value,
                metric.unit,
                metric.collected_at

            FROM UNNEST($2::TEXT[])
                AS types(metric_type)

            CROSS JOIN LATERAL (
                SELECT candidate.metric_type, candidate.value,
                    candidate.unit, candidate.collected_at
                FROM (
                    SELECT l.metric_type, l.value, l.unit, l.collected_at,
                        TRUE AS current_state
                    FROM monitoring_resource_latest l
                    WHERE l.equipment_id = $1::BIGINT
                      AND l.metric_type = types.metric_type
                      AND l.collected_at <= $3::TIMESTAMPTZ

                    UNION ALL

                    (
                        SELECT m.metric_type, m.value, m.unit, m.collected_at,
                            FALSE AS current_state
                        FROM monitoring_metrics m
                        WHERE m.equipment_id = $1::BIGINT
                          AND m.interface_id IS NULL
                          AND m.peer_id IS NULL
                          AND m.metric_type = types.metric_type
                          AND m.collected_at <= $3::TIMESTAMPTZ
                          AND m.value > '-Infinity'::DOUBLE PRECISION
                          AND m.value < 'Infinity'::DOUBLE PRECISION
                        -- Include the IS NULL index keys so PostgreSQL can preserve index order.
                        ORDER BY m.interface_id, m.peer_id, m.collected_at DESC, m.id DESC
                        LIMIT 1
                    )
                ) candidate
                ORDER BY candidate.collected_at DESC, candidate.current_state DESC
                LIMIT 1
            ) metric
        `, [
            id,
            RESOURCE_METRICS,
            asOf
        ]);

        return result.rows;
    }

    async function listInterfaces(
        id,
        { limit, offset }
    ) {
        const result = await database.query(`
            SELECT
                id::TEXT AS interface_id,
                name,
                comment,
                type,
                classification,
                running,
                disabled,
                present,
                alerts_enabled,

                rx_bytes::TEXT,
                tx_bytes::TEXT,
                rx_errors::TEXT,
                tx_errors::TEXT,

                first_seen_at,
                last_seen_at

            FROM monitoring_interfaces

            WHERE equipment_id = $1::BIGINT

            ORDER BY id

            LIMIT $2 OFFSET $3
        `, [
            id,
            limit + 1,
            offset
        ]);

        return result.rows;
    }

    async function listLinks(
        id,
        { limit, offset },
        asOf
    ) {
        const result = await database.query(`
            SELECT
                i.id::TEXT AS interface_id,
                i.name,
                i.comment,
                i.type,
                i.classification,
                i.running,
                i.disabled,
                i.present,
                i.alerts_enabled,

                i.rx_bytes::TEXT,
                i.tx_bytes::TEXT,
                i.rx_errors::TEXT,
                i.tx_errors::TEXT,

                i.first_seen_at,
                i.last_seen_at,

                COALESCE(
                    latest.metrics,
                    '[]'::JSONB
                ) AS metrics

            FROM (
                SELECT *
                FROM monitoring_interfaces
                WHERE equipment_id = $1::BIGINT
                  AND classification IN (
                      'wan_primary',
                      'wan_secondary'
                  )
                ORDER BY id
                LIMIT $2 OFFSET $3
            ) i

            LEFT JOIN LATERAL (
                SELECT jsonb_agg(
                    to_jsonb(sample) ORDER BY sample.metric_type
                ) AS metrics

                FROM UNNEST($4::TEXT[]) AS types(metric_type)

                CROSS JOIN LATERAL (
                    SELECT
                        m.metric_type,
                        m.value,
                        m.unit,
                        m.collected_at

                    FROM monitoring_metrics m

                    WHERE m.equipment_id = i.equipment_id
                      AND m.interface_id = i.id
                      AND m.peer_id IS NULL
                      AND m.metric_type = types.metric_type
                      AND m.collected_at <= $5::TIMESTAMPTZ

                    -- peer_id is NULL for every candidate and is an index prefix.
                    ORDER BY
                        m.peer_id,
                        m.collected_at DESC,
                        m.id DESC
                    LIMIT 1
                ) sample
            ) latest ON TRUE

            ORDER BY i.id
        `, [
            id,
            limit + 1,
            offset,
            [
                'rx_rate',
                'tx_rate',
                'probe_latency_avg',
                'probe_packet_loss',
                'probe_packets_sent',
                'probe_packets_received'
            ],
            asOf
        ]);

        return result.rows;
    }

    async function listWireGuardPeers(
        id,
        { limit, offset },
        asOf
    ) {
        const result = await database.query(`
            SELECT
                p.id::TEXT AS peer_id,
                p.interface_id::TEXT AS interface_id,

                i.name AS interface_name,
                i.disabled AS interface_disabled,
                i.present AS interface_present,
                i.last_seen_at AS interface_last_seen_at,

                p.name,
                p.comment,
                p.allowed_addresses,

                p.endpoint_address,
                p.endpoint_port,

                p.current_endpoint_address,
                p.current_endpoint_port,

                p.persistent_keepalive_seconds,

                p.last_handshake_at,
                p.handshake_age_seconds::TEXT,

                p.rx_bytes::TEXT,
                p.tx_bytes::TEXT,

                p.disabled,
                p.present,
                p.alerts_enabled,
                p.status AS reported_status,

                p.first_seen_at,
                p.last_seen_at,

                COALESCE(
                    latest.metrics,
                    '[]'::JSONB
                ) AS metrics

            FROM (
                SELECT *
                FROM monitoring_wireguard_peers
                WHERE equipment_id = $1::BIGINT
                ORDER BY id
                LIMIT $2 OFFSET $3
            ) p

            JOIN monitoring_interfaces i
              ON i.equipment_id = p.equipment_id
             AND i.id = p.interface_id

            LEFT JOIN LATERAL (
                SELECT jsonb_agg(
                    to_jsonb(sample) ORDER BY sample.metric_type
                ) AS metrics

                FROM UNNEST($4::TEXT[]) AS types(metric_type)

                CROSS JOIN LATERAL (
                    SELECT
                        m.metric_type,
                        m.value,
                        m.unit,
                        m.collected_at

                    FROM monitoring_metrics m

                    WHERE m.equipment_id = p.equipment_id
                      AND m.interface_id = p.interface_id
                      AND m.peer_id = p.id
                      AND m.metric_type = types.metric_type
                      AND m.collected_at <= $5::TIMESTAMPTZ

                    ORDER BY
                        m.collected_at DESC,
                        m.id DESC
                    LIMIT 1
                ) sample
            ) latest ON TRUE

            ORDER BY p.id
        `, [
            id,
            limit + 1,
            offset,
            [
                'wireguard_rx_rate',
                'wireguard_tx_rate'
            ],
            asOf
        ]);

        return result.rows;
    }

    return {
        getOverview,
        getEquipment,
        getLatestResourceMetrics,
        listInterfaces,
        listLinks,
        listWireGuardPeers
    };
}

module.exports = {
    createMonitoringReadRepository
};