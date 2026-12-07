
const pool = require('../../../config/database');

const DAY_MS = 86400000;

const DEFAULT_POLICY = Object.freeze({
    rawRetentionDays: 7,
    fiveMinuteRetentionDays: 90,
    hourlyRetentionDays: 365,
    batchSize: 10000,
    maxBatchesPerStage: 10
});

const RETENTION_LOCK_ID = 704005;

function validatePolicy(policy) {
    const fields = [
        'rawRetentionDays',
        'fiveMinuteRetentionDays',
        'hourlyRetentionDays',
        'batchSize',
        'maxBatchesPerStage'
    ];

    for (const field of fields) {
        if (
            !Number.isSafeInteger(policy[field]) ||
            policy[field] <= 0
        ) {
            throw new Error(
                `Política de retenção inválida: ${field}.`
            );
        }
    }

    if (
        policy.rawRetentionDays >=
            policy.fiveMinuteRetentionDays ||
        policy.fiveMinuteRetentionDays >=
            policy.hourlyRetentionDays
    ) {
        throw new Error(
            'Períodos de retenção inconsistentes.'
        );
    }

    if (
        policy.batchSize > 50000 ||
        policy.maxBatchesPerStage > 100
    ) {
        throw new Error(
            'Limites de processamento excedidos.'
        );
    }
}

function alignTimestamp(timestamp, resolutionSeconds) {
    if (
        timestamp === null ||
        timestamp === undefined
    ) {
        throw new Error('Timestamp obrigatório.');
    }

    if (![300, 3600].includes(resolutionSeconds)) {
        throw new Error('Resolução inválida.');
    }

    const time = new Date(timestamp).getTime();

    if (!Number.isFinite(time)) {
        throw new Error('Timestamp inválido.');
    }

    const resolutionMs = resolutionSeconds * 1000;

    return new Date(
        Math.floor(time / resolutionMs) * resolutionMs
    ).toISOString();
}

function calculateCutoffs(
    now = new Date(),
    customPolicy = {}
) {
    const policy = {
        ...DEFAULT_POLICY,
        ...customPolicy
    };

    validatePolicy(policy);

    if (now === null || now === undefined) {
        throw new Error('Timestamp obrigatório.');
    }

    const time = new Date(now).getTime();

    if (!Number.isFinite(time)) {
        throw new Error('Timestamp inválido.');
    }

    return {
        raw: alignTimestamp(
            time - policy.rawRetentionDays * DAY_MS,
            300
        ),

        fiveMinute: alignTimestamp(
            time -
                policy.fiveMinuteRetentionDays * DAY_MS,
            3600
        ),

        hourly: alignTimestamp(
            time -
                policy.hourlyRetentionDays * DAY_MS,
            3600
        )
    };
}

function calculateAverage(valueSum, sampleCount) {
    if (
        typeof valueSum !== 'number' ||
        !Number.isFinite(valueSum) ||
        !Number.isSafeInteger(sampleCount) ||
        sampleCount <= 0
    ) {
        return null;
    }

    return valueSum / sampleCount;
}

function calculatePacketLoss(sent, received) {
    if (
        !Number.isSafeInteger(sent) ||
        !Number.isSafeInteger(received) ||
        sent <= 0 ||
        received < 0 ||
        received > sent
    ) {
        return null;
    }

    return Number(
        ((sent - received) / sent * 100).toFixed(6)
    );
}


function buildRollupQuery(source) {
    if (
        source !== 'raw' &&
        source !== 'fiveMinute'
    ) {
        throw new Error(
            'Origem de agregação inválida.'
        );
    }

    const isRaw = source === 'raw';

    const sourceTable = isRaw
        ? 'monitoring_metrics'
        : 'monitoring_metric_rollups';

    const timeColumn = isRaw
        ? 'collected_at'
        : 'bucket_start';

    const resolution = isRaw ? 300 : 3600;

    const sourceFilter = isRaw
        ? ''
        : 'AND resolution_seconds = 300';

    const bucketExpression = `
        TO_TIMESTAMP(
            FLOOR(
                EXTRACT(EPOCH FROM ${timeColumn})
                / ${resolution}
            ) * ${resolution}
        )
    `;

    const sampleCount = isRaw
        ? 'COUNT(*)::BIGINT'
        : 'SUM(sample_count)::BIGINT';

    const valueSum = isRaw
        ? 'SUM(value)'
        : 'SUM(value_sum)';

    const valueMin = isRaw
        ? 'MIN(value)'
        : 'MIN(value_min)';

    const valueMax = isRaw
        ? 'MAX(value)'
        : 'MAX(value_max)';

    const firstSample = isRaw
        ? 'MIN(collected_at)'
        : 'MIN(first_sample_at)';

    const lastSample = isRaw
        ? 'MAX(collected_at)'
        : 'MAX(last_sample_at)';

    function buildUpsert(
        conflictColumns,
        predicate
    ) {
        return `
            INSERT INTO monitoring_metric_rollups (
                equipment_id,
                interface_id,
                peer_id,
                metric_type,
                unit,
                resolution_seconds,
                bucket_start,
                sample_count,
                value_sum,
                value_min,
                value_max,
                first_sample_at,
                last_sample_at
            )
            SELECT
                equipment_id,
                interface_id,
                peer_id,
                metric_type,
                unit,
                ${resolution},
                bucket_start,
                sample_count,
                value_sum,
                value_min,
                value_max,
                first_sample_at,
                last_sample_at
            FROM aggregated
            WHERE ${predicate}

            ON CONFLICT (${conflictColumns})
            WHERE ${predicate}

            DO UPDATE SET
                sample_count =
                    monitoring_metric_rollups.sample_count
                    + EXCLUDED.sample_count,

                value_sum =
                    monitoring_metric_rollups.value_sum
                    + EXCLUDED.value_sum,

                value_min = LEAST(
                    monitoring_metric_rollups.value_min,
                    EXCLUDED.value_min
                ),

                value_max = GREATEST(
                    monitoring_metric_rollups.value_max,
                    EXCLUDED.value_max
                ),

                first_sample_at = LEAST(
                    monitoring_metric_rollups.first_sample_at,
                    EXCLUDED.first_sample_at
                ),

                last_sample_at = GREATEST(
                    monitoring_metric_rollups.last_sample_at,
                    EXCLUDED.last_sample_at
                )

            RETURNING id
        `;
    }

    const equipmentUpsert = buildUpsert(
        `
            equipment_id,
            metric_type,
            unit,
            resolution_seconds,
            bucket_start
        `,
        'interface_id IS NULL'
    );

    const interfaceUpsert = buildUpsert(
        `
            equipment_id,
            interface_id,
            metric_type,
            unit,
            resolution_seconds,
            bucket_start
        `,
        'interface_id IS NOT NULL AND peer_id IS NULL'
    );

    const peerUpsert = buildUpsert(
        `
            equipment_id,
            interface_id,
            peer_id,
            metric_type,
            unit,
            resolution_seconds,
            bucket_start
        `,
        'peer_id IS NOT NULL'
    );

    return `
        WITH selected AS (
            SELECT id
            FROM ${sourceTable}
            WHERE ${timeColumn} < $1::TIMESTAMPTZ
              ${sourceFilter}
            ORDER BY ${timeColumn}, id
            LIMIT $2
            FOR UPDATE
        ),

        removed AS (
            DELETE FROM ${sourceTable} m
            USING selected s
            WHERE m.id = s.id
            RETURNING m.*
        ),

        aggregated AS (
            SELECT
                equipment_id,
                interface_id,
                peer_id,
                metric_type,
                unit,

                ${bucketExpression} AS bucket_start,

                ${sampleCount} AS sample_count,

                ${valueSum} AS value_sum,

                ${valueMin} AS value_min,

                ${valueMax} AS value_max,

                ${firstSample} AS first_sample_at,

                ${lastSample} AS last_sample_at

            FROM removed

            GROUP BY
                equipment_id,
                interface_id,
                peer_id,
                metric_type,
                unit,
                ${bucketExpression}
        ),

        equipment_rollups AS (
            ${equipmentUpsert}
        ),

        interface_rollups AS (
            ${interfaceUpsert}
        ),

        peer_rollups AS (
            ${peerUpsert}
        )

        SELECT
            (
                SELECT COUNT(*)
                FROM removed
            )::INTEGER AS source_rows,

            (
                (SELECT COUNT(*) FROM equipment_rollups)
                +
                (SELECT COUNT(*) FROM interface_rollups)
                +
                (SELECT COUNT(*) FROM peer_rollups)
            )::INTEGER AS rollups_written
    `;
}

async function executeTransaction(client, callback) {
    await client.query('BEGIN');

    try {
        await client.query(
            "SET LOCAL lock_timeout = '5s'"
        );

        await client.query(
            "SET LOCAL statement_timeout = '60s'"
        );

        const result = await callback(client);

        await client.query('COMMIT');

        return result;

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
}

async function processRollupBatch(
    client,
    source,
    cutoff,
    batchSize
) {
    const sql = buildRollupQuery(source);

    return executeTransaction(
        client,
        async transaction => {
            const result = await transaction.query(
                sql,
                [cutoff, batchSize]
            );

            return {
                sourceRows: Number(
                    result.rows[0].source_rows
                ),

                rollupsWritten: Number(
                    result.rows[0].rollups_written
                )
            };
        }
    );
}

async function expireHourlyBatch(
    client,
    cutoff,
    batchSize
) {
    return executeTransaction(
        client,
        async transaction => {
            const result = await transaction.query(`
                WITH selected AS (
                    SELECT id
                    FROM monitoring_metric_rollups
                    WHERE resolution_seconds = 3600
                      AND bucket_start < $1::TIMESTAMPTZ
                    ORDER BY bucket_start, id
                    LIMIT $2
                    FOR UPDATE
                )

                DELETE FROM monitoring_metric_rollups m
                USING selected s
                WHERE m.id = s.id
            `, [cutoff, batchSize]);

            return result.rowCount;
        }
    );
}

async function runRollupStage(
    client,
    source,
    cutoff,
    policy
) {
    const summary = {
        batches: 0,
        sourceRows: 0,
        rollupsWritten: 0,
        limitReached: false
    };

    for (
        let index = 0;
        index < policy.maxBatchesPerStage;
        index++
    ) {
        const result = await processRollupBatch(
            client,
            source,
            cutoff,
            policy.batchSize
        );

        summary.batches++;
        summary.sourceRows += result.sourceRows;

        summary.rollupsWritten +=
            result.rollupsWritten;

        if (result.sourceRows < policy.batchSize) {
            return summary;
        }
    }

    summary.limitReached = true;

    return summary;
}

async function runExpirationStage(
    client,
    cutoff,
    policy
) {
    const summary = {
        batches: 0,
        deletedRows: 0,
        limitReached: false
    };

    for (
        let index = 0;
        index < policy.maxBatchesPerStage;
        index++
    ) {
        const deleted = await expireHourlyBatch(
            client,
            cutoff,
            policy.batchSize
        );

        summary.batches++;
        summary.deletedRows += deleted;

        if (deleted < policy.batchSize) {
            return summary;
        }
    }

    summary.limitReached = true;

    return summary;
}

async function runMetricRetention({
    now = new Date(),
    policy: customPolicy = {}
} = {}, database = pool) {
    const policy = {
        ...DEFAULT_POLICY,
        ...customPolicy
    };

    validatePolicy(policy);

    const cutoffs = calculateCutoffs(now, policy);

    const client = await database.connect();

    const startedAt = Date.now();

    let locked = false;
    let discardClient = false;

    try {
        const lockResult = await client.query(`
            SELECT pg_try_advisory_lock(
                $1::BIGINT
            ) AS acquired
        `, [RETENTION_LOCK_ID]);

        locked = lockResult.rows[0].acquired === true;

        if (!locked) {
            return {
                skipped: true,
                reason: 'already_running'
            };
        }

        const raw = await runRollupStage(
            client,
            'raw',
            cutoffs.raw,
            policy
        );

        const fiveMinute = raw.limitReached
            ? {
                skipped: true,
                reason: 'raw_backlog',
                batches: 0,
                sourceRows: 0,
                rollupsWritten: 0,
                limitReached: false
        }
        : await runRollupStage(
            client,
            'fiveMinute',
            cutoffs.fiveMinute,
            policy
        );

        const hourly =
            raw.limitReached || fiveMinute.limitReached
                ? {
                    skipped: true,
                    reason: raw.limitReached
                        ? 'raw_backlog'
                        : 'five_minute_backlog',
                    batches: 0,
                    deletedRows: 0,
                    limitReached: false
            }
            : await runExpirationStage(
                client,
                cutoffs.hourly,
                policy
        );

        return {
            skipped: false,
            cutoffs,
            raw,
            fiveMinute,
            hourly,
            durationMs: Date.now() - startedAt
        };

    } catch (error) {
        discardClient = true;
        throw error;

    } finally {
        try {
            if (locked) {
                const result = await client.query(`
                    SELECT pg_advisory_unlock(
                        $1::BIGINT
                    ) AS released
                `, [RETENTION_LOCK_ID]);

                if (result.rows[0].released !== true) {
                    discardClient = true;
                }
            }

        } catch {
            discardClient = true;

        } finally {
            client.release(discardClient);
        }
    }
}

module.exports = {
    DEFAULT_POLICY,
    validatePolicy,
    alignTimestamp,
    calculateCutoffs,
    calculateAverage,
    calculatePacketLoss,
    buildRollupQuery,
    runMetricRetention
};