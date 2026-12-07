
const pool = require('../../../config/database');

const {
    createInitialState,
    processObservation
} = require('./eventStateMachine');

const EVENT_DEFINITIONS = [
    {
        type: 'equipment_unreachable',
        status: 'offline',
        severity: 'critical',
        message: 'Equipamento inacessível pelo monitoramento.'
    },
    {
        type: 'equipment_auth_error',
        status: 'auth_error',
        severity: 'warning',
        message: 'Falha de autenticação no equipamento.'
    },
    {
        type: 'equipment_tls_error',
        status: 'tls_error',
        severity: 'warning',
        message: 'Falha na validação TLS do equipamento.'
    },
    {
        type: 'equipment_api_error',
        status: 'api_error',
        severity: 'warning',
        message: 'Falha na comunicação com a API RouterOS.'
    }
];

const VALID_STATUSES = new Set([
    'online',
    'offline',
    'auth_error',
    'tls_error',
    'api_error',
    'unknown'
]);

function getEventObservation(
    equipmentStatus,
    failureStatus
) {
    if (equipmentStatus === 'online') {
        return 'healthy';
    }

    if (equipmentStatus === failureStatus) {
        return 'failed';
    }

    return 'unknown';
}

function normalizeState(row) {
    if (!row) {
        return createInitialState();
    }

    return {
        confirmedState: row.confirmed_state,
        pendingState: row.pending_state,
        consecutiveCount: row.consecutive_count,
        pendingSince: row.pending_since,
        lastObservationAt: row.last_observation_at
    };
}

async function processEquipmentObservation({
    equipmentId,
    status,
    errorCode = null,
    observedAt = new Date().toISOString(),
    maxGapMs = 120000
}, database = pool) {
    const id = String(equipmentId);

    if (
        !/^[1-9]\d{0,18}$/.test(id) ||
        BigInt(id) > 9223372036854775807n
    ) {
        throw new Error('ID do equipamento inválido.');
    }

    if (!VALID_STATUSES.has(status)) {
        throw new Error('Status do equipamento inválido.');
    }

    const client = await database.connect();

    const opened = [];
    const resolved = [];

    try {
        await client.query('BEGIN');

        // Serializa o processamento por equipamento
        // e impede eventos quando o monitoramento
        // estiver desabilitado.
        const settings = await client.query(`
            SELECT equipment_id
            FROM monitoring_settings
            WHERE equipment_id = $1
              AND enabled = TRUE
            FOR UPDATE
        `, [id]);

        if (settings.rowCount === 0) {
            await client.query('COMMIT');

            return {
                equipmentId: id,
                skipped: true,
                opened,
                resolved
            };
        }

        const statusResult = await client.query(`
            UPDATE monitoring_settings
            SET
                status = $2::VARCHAR(30),
                last_check_at = $4::TIMESTAMPTZ,

                last_success_at = CASE
                    WHEN $2::VARCHAR(30) = 'online'
                    THEN $4::TIMESTAMPTZ
                    ELSE last_success_at
                END,

                last_error = $3::TEXT

            WHERE equipment_id = $1::BIGINT
              AND enabled = TRUE
              AND (
                  last_check_at IS NULL
                  OR last_check_at < $4::TIMESTAMPTZ
              )
        `, [
            id,
            status,
            errorCode,
            observedAt
        ]);

        if (statusResult.rowCount !== 1) {
            await client.query('ROLLBACK');

            return {
                equipmentId: id,
                skipped: true,
                reason: 'stale_observation',
                opened,
                resolved
            };
        }

        for (const definition of EVENT_DEFINITIONS) {
            const current = await client.query(`
                SELECT *
                FROM monitoring_event_state
                WHERE equipment_id = $1
                  AND interface_id IS NULL
                  AND event_type = $2
                FOR UPDATE
            `, [id, definition.type]);

            const previousState = normalizeState(
                current.rows[0]
            );

            const observationStatus =
                getEventObservation(
                    status,
                    definition.status
                );

            const result = processObservation(
                previousState,
                {
                    status: observationStatus,
                    observedAt
                },
                {
                    failureThreshold: 2,
                    recoveryThreshold: 2,
                    maxGapMs
                }
            );

            if (result.ignored) {
                continue;
            }

            const state = result.state;

            await client.query(`
                INSERT INTO monitoring_event_state (
                    equipment_id,
                    interface_id,
                    event_type,
                    confirmed_state,
                    pending_state,
                    consecutive_count,
                    pending_since,
                    last_observation_at
                )
                VALUES (
                    $1, NULL, $2, $3,
                    $4, $5, $6, $7
                )
                ON CONFLICT (
                    equipment_id,
                    event_type
                )
                WHERE interface_id IS NULL
                DO UPDATE SET
                    confirmed_state =
                        EXCLUDED.confirmed_state,
                    pending_state =
                        EXCLUDED.pending_state,
                    consecutive_count =
                        EXCLUDED.consecutive_count,
                    pending_since =
                        EXCLUDED.pending_since,
                    last_observation_at =
                        EXCLUDED.last_observation_at
            `, [
                id,
                definition.type,
                state.confirmedState,
                state.pendingState,
                state.consecutiveCount,
                state.pendingSince,
                state.lastObservationAt
            ]);

            const transition = result.transition;

            if (!transition) {
                continue;
            }

            if (transition.action === 'open') {
                const details = {
                    observedStatus: status,
                    confirmedAt:
                        transition.confirmedAt,
                    confirmationThreshold: 2,
                    source: 'monitoring_scheduler'
                };

                const event = await client.query(`
                    INSERT INTO monitoring_events (
                        equipment_id,
                        interface_id,
                        event_type,
                        severity,
                        message,
                        details,
                        started_at
                    )
                    VALUES (
                        $1, NULL, $2, $3,
                        $4, $5::JSONB, $6
                    )
                    ON CONFLICT (
                        equipment_id,
                        event_type
                    )
                    WHERE interface_id IS NULL
                      AND resolved_at IS NULL
                    DO NOTHING
                    RETURNING
                        id,
                        event_type,
                        started_at
                `, [
                    id,
                    definition.type,
                    definition.severity,
                    definition.message,
                    JSON.stringify(details),
                    transition.effectiveAt
                ]);

                opened.push(...event.rows);
            }

            if (transition.action === 'resolve') {
                const details = {
                    recoveryConfirmedAt:
                        transition.confirmedAt,
                    recoveryThreshold: 2
                };

                const event = await client.query(`
                    UPDATE monitoring_events
                    SET
                        resolved_at = $3,
                        details = details || $4::JSONB
                    WHERE equipment_id = $1
                      AND event_type = $2
                      AND interface_id IS NULL
                      AND resolved_at IS NULL
                    RETURNING
                        id,
                        event_type,
                        started_at,
                        resolved_at
                `, [
                    id,
                    definition.type,
                    transition.effectiveAt,
                    JSON.stringify(details)
                ]);

                resolved.push(...event.rows);
            }
        }

        await client.query('COMMIT');

        return {
            equipmentId: id,
            status,
            skipped: false,
            opened,
            resolved
        };

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

module.exports = {
    getEventObservation,
    processEquipmentObservation
};
