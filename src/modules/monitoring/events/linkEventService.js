const pool = require('../../../config/database');

const {
    createInitialState,
    processObservation
} = require('./eventStateMachine');

const DEFAULT_OPTIONS = Object.freeze({
    failureThreshold: 2,
    recoveryThreshold: 2,
    maxGapMs: 120000,
    packetLossThreshold: 20,
    latencyThreshold: 150,
    latencyRecoveryThreshold: 100
});

const EVENT_DEFINITIONS = [
    {
        type: 'link_interface_down',
        severity: 'critical',
        message: 'Interface WAN sem estado operacional ativo.'
    },
    {
        type: 'link_internet_down',
        severity: 'critical',
        message: 'Perda total de conectividade pela WAN.'
    },
    {
        type: 'link_packet_loss',
        severity: 'warning',
        message: 'Perda parcial de pacotes acima do limite.'
    },
    {
        type: 'link_high_latency',
        severity: 'warning',
        message: 'Latência da WAN acima do limite.'
    }
];

function validateId(value) {
    const id = String(value);

    if (
        !/^[1-9]\d{0,18}$/.test(id) ||
        BigInt(id) > 9223372036854775807n
    ) {
        throw new Error('Identificador inválido.');
    }

    return id;
}

function validateOptions(options) {
    if (
        !Number.isFinite(options.packetLossThreshold) ||
        options.packetLossThreshold <= 0 ||
        options.packetLossThreshold >= 100 ||
        !Number.isFinite(options.latencyThreshold) ||
        options.latencyThreshold <= 0 ||
        !Number.isFinite(options.latencyRecoveryThreshold) ||
        options.latencyRecoveryThreshold < 0 ||
        options.latencyRecoveryThreshold >= options.latencyThreshold
    ) {
        throw new Error('Limites de qualidade inválidos.');
    }
}

function getLinkObservation(
    link,
    eventType,
    customOptions = {}
) {
    const options = {
        ...DEFAULT_OPTIONS,
        ...customOptions
    };

    validateOptions(options);

    if (eventType === 'link_interface_down') {
        if (link.operationalStatus === 'down') {
            return 'failed';
        }

        if (link.operationalStatus === 'up') {
            return 'healthy';
        }

        return 'unknown';
    }

    // Nenhum evento de qualidade pode ser confirmado
    // sem validação do caminho real da sondagem.

    if (
        link.pathVerified !== true ||
        link.operationalStatus !== 'up'
    ) {
        return 'unknown';
    }

    const status = link.internetStatus;

    if (
        !['online', 'degraded', 'offline'].includes(status)
    ) {
        return 'unknown';
    }

    const packetLoss = link.packetLoss;

    if (
        typeof packetLoss !== 'number' ||
        !Number.isFinite(packetLoss) ||
        packetLoss < 0 ||
        packetLoss > 100
    ) {
        return 'unknown';
    }

    // Rejeita observações inconsistentes.

    if (
        (status === 'online' && packetLoss !== 0) ||
        (status === 'offline' && packetLoss !== 100) ||
        (
            status === 'degraded' &&
            (packetLoss <= 0 || packetLoss >= 100)
        )
    ) {
        return 'unknown';
    }

    if (eventType === 'link_internet_down') {
        return status === 'offline'
            ? 'failed'
            : 'healthy';
    }

    // Durante perda total, não confirma recuperação
    // nem novas falhas de qualidade parcial.

    if (status === 'offline') {
        return 'unknown';
    }

    if (eventType === 'link_packet_loss') {
        return packetLoss >= options.packetLossThreshold
            ? 'failed'
            : 'healthy';
    }

    if (eventType === 'link_high_latency') {
        const latency = link.latencyAvg;

        if (
            typeof latency !== 'number' ||
            !Number.isFinite(latency) ||
            latency < 0
        ) {
            return 'unknown';
        }

        if (latency >= options.latencyThreshold) {
            return 'failed';
        }

        if (latency <= options.latencyRecoveryThreshold) {
            return 'healthy';
        }

        // Faixa de histerese.
        return 'unknown';
    }

    throw new Error('Tipo de evento desconhecido.');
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

async function processLinkObservation({
    equipmentId,
    link,
    observedAt,
    options: customOptions = {}
}, database = pool) {
    const id = validateId(equipmentId);
    const interfaceId = validateId(link.interfaceId);

    const options = {
        ...DEFAULT_OPTIONS,
        ...customOptions
    };

    validateOptions(options);

    const client = await database.connect();

    const opened = [];
    const resolved = [];

    try {
        await client.query('BEGIN');

        // Mantém a mesma ordem de bloqueio utilizada
        // pelos demais serviços de monitoramento.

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
                interfaceId,
                skipped: true,
                opened,
                resolved
            };
        }

        const interfaceResult = await client.query(`
            SELECT
                id,
                name,
                classification,
                present,
                disabled,
                alerts_enabled
            FROM monitoring_interfaces
            WHERE equipment_id = $1
              AND id = $2
            FOR UPDATE
        `, [id, interfaceId]);

        const monitoredInterface =
            interfaceResult.rows[0];

        if (
            !monitoredInterface ||
            ![
                'wan_primary',
                'wan_secondary'
            ].includes(monitoredInterface.classification)
        ) {
            await client.query('COMMIT');

            return {
                equipmentId: id,
                interfaceId,
                skipped: true,
                opened,
                resolved
            };
        }

        // Interfaces desabilitadas, ausentes ou sem
        // alertas habilitados não confirmam incidentes.

        const canObserve =
            monitoredInterface.present === true &&
            monitoredInterface.disabled === false &&
            monitoredInterface.alerts_enabled === true;

        for (const definition of EVENT_DEFINITIONS) {
            const current = await client.query(`
                SELECT *
                FROM monitoring_event_state
                WHERE equipment_id = $1
                  AND interface_id = $2
                  AND event_type = $3
                FOR UPDATE
            `, [
                id,
                interfaceId,
                definition.type
            ]);

            const observation = canObserve
                ? getLinkObservation(
                    link,
                    definition.type,
                    options
                )
                : 'unknown';

            const result = processObservation(
                normalizeState(current.rows[0]),
                {
                    status: observation,
                    observedAt
                },
                options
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
                    $1, $2, $3, $4,
                    $5, $6, $7, $8
                )
                ON CONFLICT (
                    equipment_id,
                    interface_id,
                    event_type
                )
                WHERE interface_id IS NOT NULL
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
                interfaceId,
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
                    interfaceName: monitoredInterface.name,
                    classification:
                        monitoredInterface.classification,
                    operationalStatus:
                        link.operationalStatus,
                    internetStatus:
                        link.internetStatus ?? 'unknown',
                    pathVerified:
                        link.pathVerified === true,
                    packetLoss:
                        link.packetLoss ?? null,
                    latencyAvg:
                        link.latencyAvg ?? null,
                    confirmedAt:
                        transition.confirmedAt,
                    confirmationThreshold:
                        options.failureThreshold,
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
                        $1, $2, $3, $4,
                        $5, $6::JSONB, $7
                    )
                    ON CONFLICT (
                        equipment_id,
                        interface_id,
                        event_type
                    )
                    WHERE interface_id IS NOT NULL
                      AND resolved_at IS NULL
                    DO NOTHING
                    RETURNING
                        id,
                        interface_id,
                        event_type,
                        started_at
                `, [
                    id,
                    interfaceId,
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
                    recoveryThreshold:
                        options.recoveryThreshold
                };

                const event = await client.query(`
                    UPDATE monitoring_events
                    SET
                        resolved_at = $4,
                        details = details || $5::JSONB
                    WHERE equipment_id = $1
                      AND interface_id = $2
                      AND event_type = $3
                      AND resolved_at IS NULL
                    RETURNING
                        id,
                        interface_id,
                        event_type,
                        started_at,
                        resolved_at
                `, [
                    id,
                    interfaceId,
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
            interfaceId,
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
    getLinkObservation,
    processLinkObservation
};