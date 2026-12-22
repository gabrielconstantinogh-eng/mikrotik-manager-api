
const pool = require('../../../config/database');
const { lifecycleJoins, operational } = require('../../provisioning/lifecycleRead');

function createMonitoringEventReadRepository(
    database = pool
) {
    async function listEvents(options) {
        const result = await database.query(`
            WITH filtered AS (
                SELECT
                    ev.id::TEXT AS event_id,
                    ev.equipment_id::TEXT,
                    ev.interface_id::TEXT,

                    e.name AS equipment_name,
                    i.name AS interface_name,

                    ev.event_type,
                    ev.severity,
                    ev.message,

                    ev.started_at,
                    ev.resolved_at,
                    ev.created_at,

                    jsonb_strip_nulls(
                        jsonb_build_object(
                            'observedStatus',
                                ev.details->'observedStatus',

                            'interfaceName',
                                ev.details->'interfaceName',

                            'classification',
                                ev.details->'classification',

                            'operationalStatus',
                                ev.details->'operationalStatus',

                            'internetStatus',
                                ev.details->'internetStatus',

                            'pathVerified',
                                ev.details->'pathVerified',

                            'packetLoss',
                                ev.details->'packetLoss',

                            'latencyAvg',
                                ev.details->'latencyAvg',

                            'confirmedAt',
                                ev.details->'confirmedAt',

                            'confirmationThreshold',
                                ev.details->'confirmationThreshold',

                            'recoveryConfirmedAt',
                                ev.details->'recoveryConfirmedAt',

                            'recoveryThreshold',
                                ev.details->'recoveryThreshold',

                            'source',
                                ev.details->'source',
                            'fromState',
                                ev.details->'fromState',
                            'toState',
                                ev.details->'toState',
                            'activeInterfaceId',
                                ev.details->'activeInterfaceId'
                        )
                    ) AS details

                FROM monitoring_events ev

                JOIN equipments e
                  ON e.id = ev.equipment_id
                ${lifecycleJoins}

                LEFT JOIN monitoring_interfaces i
                  ON i.equipment_id = ev.equipment_id
                 AND i.id = ev.interface_id

                WHERE (
                    $1::BIGINT IS NULL
                    OR ev.equipment_id = $1::BIGINT
                )

                -- Global operational feed excludes archived/isolating. Scoped history remains intact.
                AND ($1::BIGINT IS NOT NULL OR (${operational}))

                AND (
                    $2::BIGINT IS NULL
                    OR ev.interface_id = $2::BIGINT
                )

                AND (
                    $3::TEXT = 'all'

                    OR (
                        $3::TEXT = 'open'
                        AND ev.resolved_at IS NULL
                    )

                    OR (
                        $3::TEXT = 'resolved'
                        AND ev.resolved_at IS NOT NULL
                    )
                )

                AND (
                    $4::TEXT IS NULL
                    OR ev.severity = $4::TEXT
                )

                AND (
                    $5::TEXT IS NULL
                    OR ev.event_type = $5::TEXT
                )

                AND (
                    $6::TIMESTAMPTZ IS NULL
                    OR ev.resolved_at IS NULL
                    OR ev.resolved_at > $6::TIMESTAMPTZ
                )

                AND (
                    $7::TIMESTAMPTZ IS NULL
                    OR ev.started_at < $7::TIMESTAMPTZ
                )
            ),

            summary AS (
                SELECT
                    COUNT(*)::INTEGER AS total,

                    (
                        COUNT(*) FILTER (
                            WHERE resolved_at IS NULL
                        )
                    )::INTEGER AS open,

                    (
                        COUNT(*) FILTER (
                            WHERE resolved_at IS NOT NULL
                        )
                    )::INTEGER AS resolved,

                    (
                        COUNT(*) FILTER (
                            WHERE resolved_at IS NULL
                              AND severity = 'critical'
                        )
                    )::INTEGER AS critical_open

                FROM filtered
            ),

            page AS (
                SELECT *
                FROM filtered

                ORDER BY
                    started_at DESC,
                    event_id::BIGINT DESC

                LIMIT $8 OFFSET $9
            )

            SELECT
                statement_timestamp() AS as_of,

                (
                    SELECT to_jsonb(summary)
                    FROM summary
                ) AS summary,

                COALESCE(
                    (
                        SELECT jsonb_agg(
                            to_jsonb(page)
                            ORDER BY
                                started_at DESC,
                                event_id::BIGINT DESC
                        )
                        FROM page
                    ),
                    '[]'::JSONB
                ) AS items
        `, [
            options.equipmentId,
            options.interfaceId,
            options.status,
            options.severity,
            options.eventType,
            options.from,
            options.to,
            options.limit,
            options.offset
        ]);

        return result.rows[0];
    }

    return {
        listEvents
    };
}

module.exports = {
    createMonitoringEventReadRepository
};