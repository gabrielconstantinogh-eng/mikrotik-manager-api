
const pool = require('../../../config/database');

const {
    RouterOSRestClient
} = require('../../../integrations/routeros/routerosRestClient');

const {
    getMonitoringCredentials
} = require('../configuration/monitoringRepository');

function parseBoolean(value) {
    if (value === true || value === 'true') {
        return true;
    }

    if (value === false || value === 'false') {
        return false;
    }

    throw new Error('Valor booleano inválido do RouterOS.');
}

function parseCounter(value) {
    if (value === undefined || value === null || value === '') {
        return null;
    }

    const normalized = String(value);

    if (!/^\d{1,20}$/.test(normalized)) {
        return null;
    }

    return normalized;
}

function normalizeInterface(item) {
    if (
        !item ||
        typeof item['.id'] !== 'string' ||
        !item['.id'] ||
        typeof item.name !== 'string' ||
        !item.name ||
        typeof item.type !== 'string' ||
        !item.type
    ) {
        throw new Error('Interface inválida retornada pelo RouterOS.');
    }

    return {
        routerosId: item['.id'],
        name: item.name,
        comment: item.comment ?? '',
        type: item.type,

        running: parseBoolean(item.running),
        disabled: parseBoolean(item.disabled),

        rxBytes: parseCounter(item['rx-byte']),
        txBytes: parseCounter(item['tx-byte']),

        rxErrors: parseCounter(item['rx-error']),
        txErrors: parseCounter(item['tx-error'])
    };
}

async function collectInterfaces(equipmentId) {
    const credentials =
        await getMonitoringCredentials(equipmentId);

    if (!credentials) {
        throw new Error(
            'Equipamento não habilitado para monitoramento.'
        );
    }

    const routeros = new RouterOSRestClient(credentials);

    const rawInterfaces = await routeros.getInterfaces();

    const collectedAt = new Date().toISOString();

    if (
        !Array.isArray(rawInterfaces) ||
        rawInterfaces.length === 0
    ) {
        throw new Error(
            'Lista de interfaces inválida ou vazia.'
        );
    }

    const interfaces = rawInterfaces.map(normalizeInterface);

    const routerosIds = interfaces.map(
        item => item.routerosId
    );

    if (new Set(routerosIds).size !== routerosIds.length) {
        throw new Error(
            'IDs de interfaces duplicados na resposta REST.'
        );
    }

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

        for (const item of interfaces) {
            await client.query(
                `INSERT INTO monitoring_interfaces (
                    equipment_id,
                    routeros_id,
                    name,
                    comment,
                    type,
                    running,
                    disabled,
                    present,
                    rx_bytes,
                    tx_bytes,
                    rx_errors,
                    tx_errors,
                    first_seen_at,
                    last_seen_at
                )
                VALUES (
                    $1, $2, $3, $4, $5,
                    $6, $7, TRUE,
                    $8, $9, $10, $11,
                    $12::TIMESTAMPTZ, $12::TIMESTAMPTZ
                )

                ON CONFLICT (equipment_id, routeros_id)
                DO UPDATE SET
                    name = EXCLUDED.name,
                    comment = EXCLUDED.comment,
                    type = EXCLUDED.type,
                    running = EXCLUDED.running,
                    disabled = EXCLUDED.disabled,
                    present = TRUE,
                    rx_bytes = EXCLUDED.rx_bytes,
                    tx_bytes = EXCLUDED.tx_bytes,
                    rx_errors = EXCLUDED.rx_errors,
                    tx_errors = EXCLUDED.tx_errors,
                    last_seen_at = EXCLUDED.last_seen_at`,
                [
                    equipmentId,
                    item.routerosId,
                    item.name,
                    item.comment,
                    item.type,
                    item.running,
                    item.disabled,
                    item.rxBytes,
                    item.txBytes,
                    item.rxErrors,
                    item.txErrors,
                    collectedAt
                ]
            );
        }

        const missingResult = await client.query(
            `UPDATE monitoring_interfaces
             SET
                present = FALSE,
                running = FALSE
             WHERE equipment_id = $1
               AND present = TRUE
               AND NOT (
                   routeros_id = ANY($2::VARCHAR[])
               )`,
            [equipmentId, routerosIds]
        );

        await client.query('COMMIT');

        return {
            equipmentId: String(equipmentId),
            discovered: interfaces.length,

            running: interfaces.filter(
                item => item.running
            ).length,

            notRunning: interfaces.filter(
                item => !item.running
            ).length,

            disabled: interfaces.filter(
                item => item.disabled
            ).length,

            missing: missingResult.rowCount,

            collectedAt
        };

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;

    } finally {
        client.release();
    }
}

module.exports = {
    collectInterfaces
};
