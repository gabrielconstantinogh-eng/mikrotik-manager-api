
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

async function collectResources(equipmentId) {
    const credentials =
        await getMonitoringCredentials(equipmentId);

    if (!credentials) {
        throw new Error(
            'Equipamento não habilitado para monitoramento.'
        );
    }

    const routeros = new RouterOSRestClient(credentials);

    const rawResources = await routeros.getResources();

    const resources = normalizeResources(rawResources);
    const metrics = buildMetrics(resources);

    if (metrics.length === 0) {
        throw new Error(
            'Nenhuma métrica válida retornada pelo RouterOS.'
        );
    }

    const collectedAt = new Date().toISOString();

    const client = await pool.connect();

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

        const values = [];

        const placeholders = metrics.map((metric, index) => {
            const offset = index * 5;

            values.push(
                equipmentId,
                metric.type,
                metric.value,
                metric.unit,
                collectedAt
            );

            return `(
                $${offset + 1},
                NULL,
                $${offset + 2},
                $${offset + 3},
                $${offset + 4},
                $${offset + 5}
            )`;
        });

        const result = await client.query(
            `INSERT INTO monitoring_metrics (
                equipment_id,
                interface_id,
                metric_type,
                value,
                unit,
                collected_at
            )
            VALUES ${placeholders.join(', ')}`,
            values
        );

        await client.query('COMMIT');

        return {
            equipmentId: String(equipmentId),
            collectedAt,
            metricsStored: result.rowCount,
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
    collectResources
};
