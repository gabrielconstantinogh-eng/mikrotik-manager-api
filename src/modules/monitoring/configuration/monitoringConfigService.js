const pool = require('../../../config/database');
const net = require('node:net');

const {
    saveSettings
} = require('./monitoringRepository');

const {
    isValidEquipmentId
} = require('../read/monitoringReadService');

const {
    lockConfigWrite,
    registerMonitoringAudit
} = require('./monitoringConfigGuard');

const CLASSIFICATIONS = Object.freeze([
    'unclassified',
    'wan_primary',
    'wan_secondary',
    'lan',
    'vlan',
    'wireguard',
    'other'
]);

function invalid(message) {
    return Object.assign(
        new Error(message),
        { code: 'INVALID_MONITOR_CONFIG' }
    );
}

function validateId(id) {
    if (!isValidEquipmentId(id)) {
        throw invalid('Identificador inválido.');
    }
}

function validateActor(actor) {
    if (
        !actor ||
        !isValidEquipmentId(actor.userId) ||
        (
            actor.ipAddress != null &&
            !net.isIP(actor.ipAddress)
        )
    ) {
        throw invalid('Usuário responsável inválido.');
    }
}

function validateFields(data, allowed) {
    if (
        !data ||
        typeof data !== 'object' ||
        Array.isArray(data) ||
        Object.keys(data).length === 0 ||
        Object.keys(data).some(
            field => !allowed.includes(field)
        )
    ) {
        throw invalid('Configuração inválida.');
    }
}

function validateSettings(data) {
    validateFields(data, [
        'enabled',
        'restPort',
        'username',
        'password'
    ]);

    if (typeof data.enabled !== 'boolean') {
        throw invalid('Estado do monitoramento inválido.');
    }

    if (
        !Number.isInteger(data.restPort) ||
        data.restPort < 1 ||
        data.restPort > 65535
    ) {
        throw invalid('Porta REST inválida.');
    }

    if (
        typeof data.username !== 'string' ||
        !data.username.trim() ||
        data.username.length > 150 ||
        data.username.includes(':')
    ) {
        throw invalid('Usuário REST inválido.');
    }

    if (
        Object.hasOwn(data, 'password') &&
        (
            typeof data.password !== 'string' ||
            data.password.length < 1 ||
            data.password.length > 256
        )
    ) {
        throw invalid('Senha REST inválida.');
    }

    return {
        ...data,
        username: data.username.trim()
    };
}

function validateInterfacePatch(data) {
    validateFields(data, [
        'classification',
        'alerts_enabled'
    ]);

    if (
        Object.hasOwn(data, 'classification') &&
        !CLASSIFICATIONS.includes(data.classification)
    ) {
        throw invalid('Classificação inválida.');
    }

    if (
        Object.hasOwn(data, 'alerts_enabled') &&
        typeof data.alerts_enabled !== 'boolean'
    ) {
        throw invalid('Estado dos alertas inválido.');
    }

    return data;
}

function createMonitoringConfigService(
    database = pool,
    save = saveSettings
) {
    async function getSettings(id) {
        validateId(id);

        const result = await database.query(`
            SELECT
                e.id::TEXT AS equipment_id,

                (s.equipment_id IS NOT NULL)
                    AS configured,

                COALESCE(s.enabled, FALSE)
                    AS enabled,

                COALESCE(s.rest_port, 8443)
                    AS rest_port,

                COALESCE(
                    s.username,
                    'mkmanager-monitor'
                ) AS username,

                COALESCE(
                    s.resource_interval_seconds, 60
                ) AS resource_interval_seconds,

                COALESCE(
                    s.interface_interval_seconds, 30
                ) AS interface_interval_seconds,

                COALESCE(
                    s.link_interval_seconds, 30
                ) AS link_interval_seconds,

                COALESCE(
                    s.wireguard_interval_seconds, 60
                ) AS wireguard_interval_seconds,

                (s.password_ciphertext IS NOT NULL)
                    AS has_password,

                s.updated_at

            FROM equipments e

            LEFT JOIN monitoring_settings s
              ON s.equipment_id = e.id

            WHERE e.id = $1::BIGINT
        `, [id]);

        return result.rows[0] ?? null;
    }

    async function updateSettings(id, data, actor) {
        validateId(id);
        validateActor(actor);

        const settings = validateSettings(data);

        const result = await save(
            id,
            settings,
            { database, actor }
        );

        // Projeção explícita: nunca retornar credenciais.
        return {
            equipment_id: String(result.equipment_id),
            configured: true,
            enabled: result.enabled,
            rest_port: result.rest_port,
            username: result.username,

            resource_interval_seconds:
                result.resource_interval_seconds,

            interface_interval_seconds:
                result.interface_interval_seconds,

            link_interval_seconds:
                result.link_interval_seconds,

            wireguard_interval_seconds:
                result.wireguard_interval_seconds,

            has_password: result.has_password,
            updated_at: result.updated_at
        };
    }

    async function updateInterface(id, data, actor) {
        validateId(id);
        validateActor(actor);

        const patch = validateInterfacePatch(data);

        const client = await database.connect();

        try {
            await client.query('BEGIN');

            const lookup = await client.query(`
                SELECT equipment_id::TEXT
                FROM monitoring_interfaces
                WHERE id = $1::BIGINT
            `, [id]);

            if (!lookup.rows[0]) {
                await client.query('ROLLBACK');
                return null;
            }

            const equipmentId =
                lookup.rows[0].equipment_id;

            await lockConfigWrite(
                client,
                equipmentId
            );

            // Mesma ordem de bloqueio dos coletores.
            await client.query(`
                SELECT equipment_id
                FROM monitoring_settings
                WHERE equipment_id = $1::BIGINT
                FOR UPDATE
            `, [equipmentId]);

            const currentResult = await client.query(`
                SELECT
                    classification,
                    alerts_enabled
                FROM monitoring_interfaces
                WHERE id = $1::BIGINT
                  AND equipment_id = $2::BIGINT
                FOR UPDATE
            `, [id, equipmentId]);

            const current = currentResult.rows[0];

            if (!current) {
                await client.query('ROLLBACK');
                return null;
            }

            const classification =
                patch.classification ??
                current.classification;

            const alertsEnabled =
                patch.alerts_enabled ??
                current.alerts_enabled;

            const result = await client.query(`
                UPDATE monitoring_interfaces

                SET
                    classification = $3,
                    alerts_enabled = $4

                WHERE id = $1::BIGINT
                  AND equipment_id = $2::BIGINT

                RETURNING
                    id::TEXT AS interface_id,
                    equipment_id::TEXT,
                    name,
                    classification,
                    alerts_enabled,
                    updated_at
            `, [
                id,
                equipmentId,
                classification,
                alertsEnabled
            ]);

            if (
                classification !== current.classification ||
                alertsEnabled !== current.alerts_enabled
            ) {
                await client.query(`
                    UPDATE monitoring_event_state
                    SET
                        pending_state = NULL,
                        pending_since = NULL,
                        consecutive_count = 0
                    WHERE equipment_id = $1::BIGINT
                      AND interface_id = $2::BIGINT
                `, [equipmentId, id]);
            }

            await registerMonitoringAudit(
                client,
                actor,
                'monitoring.interface.update',
                'monitoring_interface',
                id,
                {
                    equipment_id: equipmentId,

                    before: {
                        classification:
                            current.classification,

                        alerts_enabled:
                            current.alerts_enabled
                    },

                    after: {
                        classification,

                        alerts_enabled:
                            alertsEnabled
                    }
                }
            );

            await client.query('COMMIT');

            return result.rows[0];

        } catch (error) {
            await client.query('ROLLBACK');
            throw error;

        } finally {
            client.release();
        }
    }

    return {
        getSettings,
        updateSettings,
        updateInterface
    };
}

module.exports = {
    CLASSIFICATIONS,
    validateSettings,
    validateInterfacePatch,
    createMonitoringConfigService
};