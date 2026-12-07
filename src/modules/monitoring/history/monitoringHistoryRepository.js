const pool = require('../../../config/database');

const MAX_POINTS = 10000;

function buildHistoryQuery(resolution, scope) {
    const scopeFilters = {
        equipment: `
            AND m.interface_id IS NULL
            AND m.peer_id IS NULL
        `,

        interface: `
            AND m.interface_id = $2::BIGINT
            AND m.peer_id IS NULL
        `,

        peer: `
            AND m.interface_id = $2::BIGINT
            AND m.peer_id = $3::BIGINT
        `
    };

    if (
        !Object.hasOwn(scopeFilters, scope) ||
        ![0, 300, 3600].includes(resolution)
    ) {
        throw new Error('Consulta histórica inválida.');
    }

    const filter = scopeFilters[scope];

    const scopeQuery = `
        SELECT
            EXISTS (
                SELECT 1
                FROM equipments e
                WHERE e.id = $1::BIGINT
            )

            AND (
                $2::BIGINT IS NULL
                OR EXISTS (
                    SELECT 1
                    FROM monitoring_interfaces i
                    WHERE i.equipment_id = $1::BIGINT
                      AND i.id = $2::BIGINT
                )
            )

            AND (
                $3::BIGINT IS NULL
                OR EXISTS (
                    SELECT 1
                    FROM monitoring_wireguard_peers p
                    WHERE p.equipment_id = $1::BIGINT
                      AND p.interface_id = $2::BIGINT
                      AND p.id = $3::BIGINT
                )
            ) AS found,

            $8::INTEGER AS resolution_seconds
    `;

    const rawFilter = `
        m.equipment_id = $1::BIGINT
        AND m.metric_type = $4::TEXT
        AND m.unit = $5::TEXT
        AND m.collected_at >= $6::TIMESTAMPTZ
        AND m.collected_at < $7::TIMESTAMPTZ

        AND m.value > '-Infinity'::DOUBLE PRECISION
        AND m.value < 'Infinity'::DOUBLE PRECISION

        ${filter}

        AND (SELECT found FROM scope)
    `;

    // Consulta das observações originais.

    if (resolution === 0) {
        return `
            WITH scope AS (
                ${scopeQuery}
            ),

            points AS (
                SELECT
                    m.id AS sample_id,
                    m.collected_at AS timestamp,

                    1::BIGINT AS sample_count,

                    m.value AS value_sum,
                    m.value AS value_min,
                    m.value AS value_max,

                    m.collected_at AS first_sample_at,
                    m.collected_at AS last_sample_at

                FROM monitoring_metrics m

                WHERE ${rawFilter}

                ORDER BY m.collected_at, m.id

                LIMIT $9
            )

            SELECT s.found, p.*

            FROM scope s

            LEFT JOIN points p
                ON s.found

            ORDER BY
                p.timestamp,
                p.sample_id
        `;
    }

    // Agregação de dados brutos e rollups existentes.

    return `
        WITH scope AS (
            ${scopeQuery}
        ),

        samples AS (
            SELECT
                m.collected_at AS source_time,

                1::BIGINT AS sample_count,

                m.value AS value_sum,
                m.value AS value_min,
                m.value AS value_max,

                m.collected_at AS first_sample_at,
                m.collected_at AS last_sample_at

            FROM monitoring_metrics m

            WHERE ${rawFilter}

            UNION ALL

            SELECT
                m.bucket_start AS source_time,

                m.sample_count,

                m.value_sum,
                m.value_min,
                m.value_max,

                m.first_sample_at,
                m.last_sample_at

            FROM monitoring_metric_rollups m

            WHERE m.equipment_id = $1::BIGINT
              AND m.metric_type = $4::TEXT
              AND m.unit = $5::TEXT

              AND m.bucket_start >= $6::TIMESTAMPTZ
              AND m.bucket_start < $7::TIMESTAMPTZ

              AND m.resolution_seconds <= $8::INTEGER

              ${filter}

              AND (SELECT found FROM scope)
        ),

        points AS (
            SELECT
                NULL::BIGINT AS sample_id,

                date_bin(
                    $8::INTEGER * INTERVAL '1 second',
                    source_time,
                    TIMESTAMPTZ '1970-01-01 00:00:00+00'
                ) AS timestamp,

                SUM(sample_count)::BIGINT AS sample_count,

                SUM(value_sum) AS value_sum,
                MIN(value_min) AS value_min,
                MAX(value_max) AS value_max,

                MIN(first_sample_at) AS first_sample_at,
                MAX(last_sample_at) AS last_sample_at

            FROM samples

            GROUP BY timestamp

            ORDER BY timestamp

            LIMIT $9
        )

        SELECT s.found, p.*

        FROM scope s

        LEFT JOIN points p
            ON s.found

        ORDER BY p.timestamp
    `;
}

function createMonitoringHistoryRepository(
    database = pool
) {
    async function readSeries(equipmentId, options) {
        const result = await database.query(
            buildHistoryQuery(
                options.resolutionSeconds,
                options.scope
            ),
            [
                equipmentId,
                options.interfaceId,
                options.peerId,

                options.metric,
                options.unit,

                options.from,
                options.to,

                options.resolutionSeconds,
                MAX_POINTS + 1
            ]
        );

        return {
            found: result.rows[0]?.found === true,

            points: result.rows.filter(
                row => row.timestamp != null
            )
        };
    }

    return {
        readSeries
    };
}

module.exports = {
    MAX_POINTS,
    buildHistoryQuery,
    createMonitoringHistoryRepository
};