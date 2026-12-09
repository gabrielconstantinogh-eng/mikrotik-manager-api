
const pool = require('../../../config/database');

const {
    RouterOSRestClient
} = require('../../../integrations/routeros/routerosRestClient');

const {
    getMonitoringCredentials
} = require('../configuration/monitoringRepository');

function parseNumber(value) {
    if (
        value === undefined ||
        value === null ||
        String(value).trim() === ''
    ) {
        return null;
    }

    const number = Number(value);

    if (!Number.isFinite(number) || number < 0) {
        return null;
    }

    return number;
}

function parseUptime(value) {
    if (typeof value !== 'string' || !value.trim()) {
        return null;
    }

    const normalized = value.trim();

    const units = {
        w: 604800,
        d: 86400,
        h: 3600,
        m: 60,
        s: 1
    };

    const matches = [
        ...normalized.matchAll(/(\d+)([wdhms])/g)
    ];

    if (
        matches.length === 0 ||
        matches.map(match => match[0]).join('') !== normalized
    ) {
        return null;
    }

    const seconds = matches.reduce(
        (total, match) =>
            total + Number(match[1]) * units[match[2]],
        0
    );

    return Number.isSafeInteger(seconds)
        ? seconds
        : null;
}

function calculateUsage(total, free) {
    if (
        total === null ||
        free === null ||
        total <= 0 ||
        free > total
    ) {
        return null;
    }

    return Number(
        (((total - free) / total) * 100).toFixed(2)
    );
}

function normalizeResources(raw) {
    if (
        !raw ||
        typeof raw !== 'object' ||
        Array.isArray(raw)
    ) {
        throw new Error(
            'Resposta de recursos inválida do RouterOS.'
        );
    }

    const cpuLoad = parseNumber(raw['cpu-load']);

    const memoryTotal = parseNumber(raw['total-memory']);
    const memoryFree = parseNumber(raw['free-memory']);

    const diskTotal = parseNumber(raw['total-hdd-space']);
    const diskFree = parseNumber(raw['free-hdd-space']);

    return {
        boardName: raw['board-name'] ?? null,
        architecture: raw['architecture-name'] ?? null,
        version: raw.version ?? null,
        platform: raw.platform ?? null,

        cpu: raw.cpu ?? null,
        cpuCount: parseNumber(raw['cpu-count']),
        cpuFrequency: parseNumber(raw['cpu-frequency']),

        cpuLoad: cpuLoad !== null && cpuLoad <= 100
            ? cpuLoad
            : null,

        memoryTotal,
        memoryFree,

        memoryUsed:
            memoryTotal !== null &&
            memoryFree !== null &&
            memoryFree <= memoryTotal
                ? memoryTotal - memoryFree
                : null,

        memoryUsage: calculateUsage(
            memoryTotal,
            memoryFree
        ),

        diskTotal,
        diskFree,

        diskUsed:
            diskTotal !== null &&
            diskFree !== null &&
            diskFree <= diskTotal
                ? diskTotal - diskFree
                : null,

        diskUsage: calculateUsage(
            diskTotal,
            diskFree
        ),

        uptime: raw.uptime ?? null,
        uptimeSeconds: parseUptime(raw.uptime)
    };
}

function buildMetrics(resources) {
    const metrics = [
        {
            type: 'cpu_load',
            value: resources.cpuLoad,
            unit: 'percent'
        },
        {
            type: 'memory_total',
            value: resources.memoryTotal,
            unit: 'bytes'
        },
        {
            type: 'memory_free',
            value: resources.memoryFree,
            unit: 'bytes'
        },
        {
            type: 'memory_used',
            value: resources.memoryUsed,
            unit: 'bytes'
        },
        {
            type: 'memory_usage',
            value: resources.memoryUsage,
            unit: 'percent'
        },
        {
            type: 'disk_total',
            value: resources.diskTotal,
            unit: 'bytes'
        },
        {
            type: 'disk_free',
            value: resources.diskFree,
            unit: 'bytes'
        },
        {
            type: 'disk_used',
            value: resources.diskUsed,
            unit: 'bytes'
        },
        {
            type: 'disk_usage',
            value: resources.diskUsage,
            unit: 'percent'
        },
        {
            type: 'uptime',
            value: resources.uptimeSeconds,
            unit: 'seconds'
        }
    ];

    return metrics.filter(
        metric => Number.isFinite(metric.value)
    );
}

const resourceMetricRows = `
    SELECT $1::BIGINT, sample.metric_type, sample.value, sample.unit, $5::TIMESTAMPTZ
    FROM UNNEST($2::TEXT[], $3::DOUBLE PRECISION[], $4::TEXT[])
        AS sample(metric_type, value, unit)
`;

function resourceMetricParams(equipmentId, metrics, collectedAt) {
    return [
        equipmentId,
        metrics.map(metric => metric.type),
        metrics.map(metric => metric.value),
        metrics.map(metric => metric.unit),
        collectedAt
    ];
}

async function storeResourceMetrics(client, equipmentId, metrics, collectedAt) {
    const historical = metrics.filter(metric => metric.unit !== 'bytes');
    const latest = metrics.filter(metric => metric.unit === 'bytes');

    let metricsStored = 0;

    if (historical.length > 0) {
        const result = await client.query(`
            INSERT INTO monitoring_metrics (
                equipment_id, metric_type, value, unit, collected_at
            )
            ${resourceMetricRows}
        `, resourceMetricParams(equipmentId, historical, collectedAt));

        metricsStored = result.rowCount;
    }

    if (latest.length > 0) {
        await client.query(`
            INSERT INTO monitoring_resource_latest (
                equipment_id, metric_type, value, unit, collected_at
            )
            ${resourceMetricRows}
            ON CONFLICT (equipment_id, metric_type) DO UPDATE SET
                value = EXCLUDED.value,
                unit = EXCLUDED.unit,
                collected_at = EXCLUDED.collected_at
            WHERE EXCLUDED.collected_at > monitoring_resource_latest.collected_at
        `, resourceMetricParams(equipmentId, latest, collectedAt));
    }

    return metricsStored;
}

async function collectResources(
    equipmentId,
    {
        database = pool,
        getCredentials = getMonitoringCredentials,
        createClient = credentials => new RouterOSRestClient(credentials)
    } = {}
) {
    const credentials = await getCredentials(equipmentId);

    if (!credentials) {
        throw new Error(
            'Equipamento não habilitado para monitoramento.'
        );
    }

    const routeros = createClient(credentials);

    const rawResources = await routeros.getResources();
    const collectedAt = new Date().toISOString();

    const resources = normalizeResources(rawResources);
    const metrics = buildMetrics(resources);

    if (metrics.length === 0) {
        throw new Error(
            'Nenhuma métrica válida retornada pelo RouterOS.'
        );
    }

    const client = await database.connect();

    try {
        await client.query('BEGIN');

        const settings = await client.query(
            `SELECT equipment_id
             FROM monitoring_settings
             WHERE equipment_id = $1
               AND enabled = TRUE
             FOR UPDATE`,
            [equipmentId]
        );

        if (settings.rowCount !== 1) {
            throw new Error(
                'Monitoramento desabilitado durante a coleta.'
            );
        }

        const metricsStored = await storeResourceMetrics(client, equipmentId, metrics, collectedAt);

        await client.query('COMMIT');

        return {
            equipmentId: String(equipmentId),
            collectedAt,
            metricsStored,
            resources
        };

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;

    } finally {
        client.release();
    }
}

module.exports = {
    collectResources, normalizeResources, buildMetrics, storeResourceMetrics
};
