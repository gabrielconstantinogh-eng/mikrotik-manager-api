const {
    MAX_POINTS,
    createMonitoringHistoryRepository
} = require('./monitoringHistoryRepository');

const {
    isValidEquipmentId
} = require('../read/monitoringReadService');

const {
    calculateCutoffs
} = require('../retention/metricRetentionService');

const DAY_MS = 86400000;

const RESOLUTIONS = Object.freeze({
    raw: {
        seconds: 0,
        maxRangeMs: DAY_MS,
        cutoff: 'raw'
    },

    '5m': {
        seconds: 300,
        maxRangeMs: 7 * DAY_MS,
        cutoff: 'fiveMinute'
    },

    '1h': {
        seconds: 3600,
        maxRangeMs: 365 * DAY_MS,
        cutoff: 'hourly'
    }
});


// Lista explícita de métricas disponíveis.

const METRICS = Object.freeze({
    cpu_load: ['equipment', 'percent'],

    memory_total: ['equipment', 'bytes'],
    memory_free: ['equipment', 'bytes'],
    memory_used: ['equipment', 'bytes'],
    memory_usage: ['equipment', 'percent'],

    disk_total: ['equipment', 'bytes'],
    disk_free: ['equipment', 'bytes'],
    disk_used: ['equipment', 'bytes'],
    disk_usage: ['equipment', 'percent'],

    uptime: ['equipment', 'seconds'],

    rx_rate: ['interface', 'bps'],
    tx_rate: ['interface', 'bps'],

    probe_latency_avg: ['interface', 'ms'],
    probe_packet_loss: ['interface', 'percent'],
    probe_packets_sent: ['interface', 'packets'],
    probe_packets_received: ['interface', 'packets'],

    wireguard_rx_bytes: ['peer', 'bytes'],
    wireguard_tx_bytes: ['peer', 'bytes'],

    wireguard_rx_rate: ['peer', 'bps'],
    wireguard_tx_rate: ['peer', 'bps'],

    wireguard_handshake_age: ['peer', 'seconds']
});

function invalidHistory(message) {
    const error = new Error(message);

    error.code = 'INVALID_HISTORY_QUERY';

    return error;
}

function parseTimestamp(value) {
    if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/
            .test(value)
    ) {
        throw invalidHistory(
            'Timestamp UTC inválido.'
        );
    }

    const date = new Date(value);

    if (!Number.isFinite(date.getTime())) {
        throw invalidHistory(
            'Timestamp inválido.'
        );
    }

    const canonical = value.includes('.')
        ? value
        : value.replace('Z', '.000Z');

    if (date.toISOString() !== canonical) {
        throw invalidHistory(
            'Data ou horário inválido.'
        );
    }

    return date;
}

function normalizeHistoryQuery(
    equipmentId,
    query,
    now = new Date()
) {
    if (!isValidEquipmentId(equipmentId)) {
        throw invalidHistory(
            'ID do equipamento inválido.'
        );
    }

    if (
        !query ||
        !Object.hasOwn(METRICS, query.metric)
    ) {
        throw invalidHistory(
            'Métrica não permitida.'
        );
    }

    const resolution = query.resolution ?? 'raw';

    if (
        !Object.hasOwn(
            RESOLUTIONS,
            resolution
        )
    ) {
        throw invalidHistory(
            'Resolução inválida.'
        );
    }

    const policy = RESOLUTIONS[resolution];

    const from = parseTimestamp(query.from);
    const to = parseTimestamp(query.to);

    const fromMs = from.getTime();
    const toMs = to.getTime();

    if (
        !Number.isFinite(now.getTime()) ||
        fromMs >= toMs ||
        toMs > now.getTime()
    ) {
        throw invalidHistory(
            'Intervalo temporal inválido.'
        );
    }

    if (
        toMs - fromMs >
        policy.maxRangeMs
    ) {
        throw invalidHistory(
            'Período máximo excedido.'
        );
    }

    const cutoffs = calculateCutoffs(now);

    const cutoffMs = new Date(
        cutoffs[policy.cutoff]
    ).getTime();

    if (fromMs < cutoffMs) {
        throw invalidHistory(
            'Período fora da retenção desta resolução.'
        );
    }

    // Não dividir rollups em frações que não podem
    // ser reconstruídas a partir das agregações.

    if (policy.seconds > 0) {
        const bucketMs = policy.seconds * 1000;

        if (
            fromMs % bucketMs !== 0 ||
            toMs % bucketMs !== 0
        ) {
            throw invalidHistory(
                'Intervalo não alinhado à resolução.'
            );
        }
    }

    const [scope, unit] =
        METRICS[query.metric];

    const interfaceId =
        query.interface_id ?? null;

    const peerId =
        query.peer_id ?? null;

    const validInterface =
        isValidEquipmentId(interfaceId);

    const validPeer =
        isValidEquipmentId(peerId);

    if (
        scope === 'equipment' &&
        (
            interfaceId !== null ||
            peerId !== null
        )
    ) {
        throw invalidHistory(
            'Métrica de equipamento não aceita interface ou peer.'
        );
    }

    if (
        scope === 'interface' &&
        (
            !validInterface ||
            peerId !== null
        )
    ) {
        throw invalidHistory(
            'Informe uma interface válida.'
        );
    }

    if (
        scope === 'peer' &&
        (
            !validInterface ||
            !validPeer
        )
    ) {
        throw invalidHistory(
            'Informe a interface e o peer.'
        );
    }

    return {
        metric: query.metric,
        unit,
        scope,

        interfaceId,
        peerId,

        resolution,
        resolutionSeconds: policy.seconds,

        from: from.toISOString(),
        to: to.toISOString()
    };
}


function normalizePoint(row) {
    const count = Number(row.sample_count);

    if (
        !Number.isSafeInteger(count) ||
        count <= 0 ||
        !Number.isFinite(row.value_sum) ||
        !Number.isFinite(row.value_min) ||
        !Number.isFinite(row.value_max) ||
        row.value_min > row.value_max
    ) {
        throw new Error(
            'Agregação histórica inconsistente.'
        );
    }

    return {
        timestamp: row.timestamp,

        value: row.value_sum / count,

        min: row.value_min,
        max: row.value_max,

        sum: row.value_sum,
        sample_count: count,

        first_sample_at: row.first_sample_at,
        last_sample_at: row.last_sample_at
    };
}

function createMonitoringHistoryService(
    repository =
        createMonitoringHistoryRepository(),

    clock = () => new Date()
) {
    async function getHistory(
        equipmentId,
        query
    ) {
        const options = normalizeHistoryQuery(
            equipmentId,
            query,
            clock()
        );

        const result =
            await repository.readSeries(
                equipmentId,
                options
            );

        if (!result.found) {
            return null;
        }

        if (result.points.length > MAX_POINTS) {
            throw invalidHistory(
                'Quantidade máxima de pontos excedida.'
            );
        }

        return {
            equipment_id: equipmentId,

            interface_id:
                options.interfaceId,

            peer_id:
                options.peerId,

            metric: options.metric,
            unit: options.unit,
            scope: options.scope,

            resolution:
                options.resolution,

            resolution_seconds:
                options.resolutionSeconds,

            from: options.from,
            to: options.to,

            point_count:
                result.points.length,

            points: result.points.map(
                normalizePoint
            )
        };
    }

    return {
        getHistory
    };
}

module.exports = {
    normalizeHistoryQuery,
    normalizePoint,
    createMonitoringHistoryService
};
