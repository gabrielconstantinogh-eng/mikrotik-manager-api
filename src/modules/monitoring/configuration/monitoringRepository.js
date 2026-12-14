
const pool = require('../../../config/database');

const {
    encryptPassword,
    decryptPassword
} = require('../../../shared/security/credentialEncryptionService');

const net = require('node:net');
const { profileAddress } = require('../../../config/deploymentProfile');

const {
    lockConfigWrite,
    registerMonitoringAudit
} = require('./monitoringConfigGuard');

function validateEquipmentId(id) {
    const value = String(id);

    if (
        !/^[1-9]\d*$/.test(value) ||
        BigInt(value) > 9223372036854775807n
    ) {
        throw new Error('ID do equipamento inválido.');
    }

    return value;
}

function validateHost(host, reservationId, profile) {
    if (reservationId != null) {
        try { profileAddress(profile, host); return true; }
        catch { return false; }
    }
    return (
        net.isIPv4(host) &&
        host.startsWith('10.10.0.') &&
        Number(host.split('.')[3]) >= 2 &&
        Number(host.split('.')[3]) <= 254
    );
}

async function saveSettings(
    equipmentId,
    data,
    {
        database = pool,
        encrypt = encryptPassword,
        actor = null,
        profile = process.env.MKM_DEPLOYMENT_PROFILE ?? 'lab'
    } = {}
) {
    const id = validateEquipmentId(equipmentId);

    if (
        !data ||
        typeof data !== 'object' ||
        Array.isArray(data)
    ) {
        throw new Error(
            'Configurações de monitoramento inválidas.'
        );
    }

    const {
        enabled = false,
        restPort = 8443,
        username = 'mkmanager-monitor',
        password
    } = data;

    if (typeof enabled !== 'boolean') {
        throw new Error('Estado do monitoramento inválido.');
    }

    if (
        !Number.isInteger(restPort) ||
        restPort < 1 ||
        restPort > 65535
    ) {
        throw new Error('Porta REST inválida.');
    }

    if (
        typeof username !== 'string' ||
        !username.trim() ||
        username.length > 150 ||
        username.includes(':')
    ) {
        throw new Error('Usuário REST inválido.');
    }

    if (
        password !== undefined &&
        (
            typeof password !== 'string' ||
            password.length === 0
        )
    ) {
        throw new Error('Senha REST inválida.');
    }

    const encrypted = password === undefined
        ? null
        : encrypt(password);

    const client = await database.connect();

    try {
        await client.query('BEGIN');

        if (actor) {
            await lockConfigWrite(client, id);
        }

        const equipmentResult = await client.query(
            `SELECT id, host, provisioning_reservation_id
             FROM equipments
             WHERE id = $1
             FOR UPDATE`,
            [id]
        );

        const equipment = equipmentResult.rows[0];

        if (!equipment) {
            throw Object.assign(
                new Error('Equipamento não encontrado.'),
                { code: 'MONITOR_CONFIG_NOT_FOUND' }
            );
        }

        if (!validateHost(equipment.host, equipment.provisioning_reservation_id, profile)) {
            throw Object.assign(
                new Error(
                    'Equipamento fora da rede de monitoramento.'
                ),
                { code: 'INVALID_MONITOR_CONFIG' }
            );
        }

        if (equipment.provisioning_reservation_id != null && restPort !== 8443) {
            throw Object.assign(new Error('Equipamentos provisionados utilizam REST 8443.'),
                { code: 'INVALID_MONITOR_CONFIG' });
        }

        const currentResult = await client.query(
            `SELECT
                password_ciphertext,
                password_nonce,
                password_auth_tag
             FROM monitoring_settings
             WHERE equipment_id = $1
             FOR UPDATE`,
            [id]
        );

        const current = currentResult.rows[0];

        const credential = encrypted ?? {
            ciphertext:
                current?.password_ciphertext ?? null,

            nonce:
                current?.password_nonce ?? null,

            authTag:
                current?.password_auth_tag ?? null
        };

        if (
            enabled &&
            !credential.ciphertext
        ) {
            throw Object.assign(
                new Error(
                    'Informe a senha de monitoramento.'
                ),
                { code: 'INVALID_MONITOR_CONFIG' }
            );
        }

        const result = await client.query(
            `INSERT INTO monitoring_settings (
                equipment_id,
                enabled,
                rest_port,
                username,
                password_ciphertext,
                password_nonce,
                password_auth_tag
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)

            ON CONFLICT (equipment_id)
            DO UPDATE SET
                enabled = EXCLUDED.enabled,
                rest_port = EXCLUDED.rest_port,
                username = EXCLUDED.username,

                password_ciphertext =
                    EXCLUDED.password_ciphertext,

                password_nonce =
                    EXCLUDED.password_nonce,

                password_auth_tag =
                    EXCLUDED.password_auth_tag,

                status = 'unknown',
                last_check_at = NULL,
                last_success_at = NULL,
                last_error = NULL

            RETURNING
                equipment_id,
                enabled,
                rest_port,
                username,
                status,
                resource_interval_seconds,
                interface_interval_seconds,
                link_interval_seconds,
                wireguard_interval_seconds,
                updated_at,
                (password_ciphertext IS NOT NULL)
                    AS has_password`,
            [
                id,
                enabled,
                restPort,
                username.trim(),
                credential.ciphertext,
                credential.nonce,
                credential.authTag
            ]
        );

        if (actor) {
            // Uma nova configuração não deve herdar
            // confirmações pendentes da configuração anterior.

            await client.query(`
                UPDATE monitoring_event_state
                SET
                    pending_state = NULL,
                    pending_since = NULL,
                    consecutive_count = 0
                WHERE equipment_id = $1
            `, [id]);

            await registerMonitoringAudit(
                client,
                actor,
                'monitoring.settings.update',
                'equipment',
                id,
                {
                    enabled,
                    rest_port: restPort,
                    credential_changed:
                        encrypted !== null
                }
            );
        }

        await client.query('COMMIT');

        return result.rows[0];

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function getSettings(equipmentId) {
    const id = validateEquipmentId(equipmentId);

    const result = await pool.query(
        `SELECT
            equipment_id,
            enabled,
            rest_port,
            username,
            status,
            resource_interval_seconds,
            interface_interval_seconds,
            link_interval_seconds,
            wireguard_interval_seconds,
            last_check_at,
            last_success_at,
            last_error,
            updated_at,
            (password_ciphertext IS NOT NULL)
                AS has_password
         FROM monitoring_settings
         WHERE equipment_id = $1`,
        [id]
    );

    return result.rows[0] ?? null;
}

async function listEnabledEquipments(equipmentId = null) {
    const result = await pool.query(
        `SELECT
            e.id AS equipment_id,
            e.name,
            e.host,
            m.rest_port,
            m.username,
            m.status,
            m.last_check_at,
            m.resource_interval_seconds,
            m.interface_interval_seconds,
            m.link_interval_seconds,
            m.wireguard_interval_seconds
         FROM monitoring_settings m
         JOIN equipments e
            ON e.id = m.equipment_id
         WHERE m.enabled = TRUE
           AND (
               $1::BIGINT IS NULL
               OR e.id = $1::BIGINT
           )
         ORDER BY e.id`,
        [equipmentId]
    );

    return result.rows;
}

async function getMonitoringCredentials(equipmentId, { database = pool, decrypt = decryptPassword, profile = process.env.MKM_DEPLOYMENT_PROFILE ?? 'lab' } = {}) {
    const id = validateEquipmentId(equipmentId);

    const result = await database.query(
        `SELECT
            e.host,
            e.provisioning_reservation_id,
            m.rest_port,
            m.username,
            m.password_ciphertext,
            m.password_nonce,
            m.password_auth_tag
         FROM monitoring_settings m
         JOIN equipments e
            ON e.id = m.equipment_id
         WHERE m.equipment_id = $1
           AND m.enabled = TRUE`,
        [id]
    );

    const row = result.rows[0];

    if (!row) {
        return null;
    }

    if (!validateHost(row.host, row.provisioning_reservation_id, profile)) {
        throw new Error(
            'Endereço de monitoramento inválido.'
        );
    }

    const password = decrypt({
        ciphertext: row.password_ciphertext,
        nonce: row.password_nonce,
        authTag: row.password_auth_tag
    });

    return {
        host: row.host,
        port: row.rest_port,
        username: row.username,
        password,
        ...(row.provisioning_reservation_id != null ? {
            transport: 'isolated',
            equipmentId: id,
            // Fresh policy on every REST request, including a reused client.
            async getCertificateFingerprints() {
                const result = await database.query(
                    `SELECT c.fingerprint_sha256
                     FROM provisioning_certificates c
                     JOIN equipments e ON e.provisioning_reservation_id = c.reservation_id
                     WHERE e.id = $1 AND e.provisioning_reservation_id = $2
                       AND e.host = $3 AND c.revoked_at IS NULL
                       AND c.not_before <= clock_timestamp()
                       AND c.not_after > clock_timestamp()
                     ORDER BY c.not_after DESC LIMIT 3`,
                    [id, row.provisioning_reservation_id, row.host]
                );
                return result.rows.map(item => item.fingerprint_sha256);
            }
        } : {})
    };
}

module.exports = {
    saveSettings,
    getSettings,
    listEnabledEquipments,
    getMonitoringCredentials
};
