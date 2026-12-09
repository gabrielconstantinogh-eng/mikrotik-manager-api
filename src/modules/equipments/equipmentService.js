
const pool = require('../../config/database');
const { lifecycleStatus, lifecycleJoins } = require('../provisioning/lifecycleRead');

const {
    encryptPassword,
    decryptPassword
} = require('../../shared/security/credentialEncryptionService');

const ALLOWED_FIELDS = new Set([
    'name',
    'host',
    'port',
    'username',
    'description',
    'favorite',
    'password'
]);

const MAX_BIGINT = 9223372036854775807n;
const MAX_DESCRIPTION_LENGTH = 2000;

class ValidationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ValidationError';
        this.statusCode = 400;
    }
}

function validateId(id) {
    let normalized;

    if (typeof id === 'string') {
        if (!/^[1-9]\d*$/.test(id)) {
            throw new ValidationError('ID do equipamento inválido.');
        }

        normalized = id;
    } else if (typeof id === 'number') {
        if (!Number.isSafeInteger(id) || id < 1) {
            throw new ValidationError('ID do equipamento inválido.');
        }

        normalized = String(id);
    } else if (typeof id === 'bigint') {
        if (id < 1n) {
            throw new ValidationError('ID do equipamento inválido.');
        }

        normalized = id.toString();
    } else {
        throw new ValidationError('ID do equipamento inválido.');
    }

    if (BigInt(normalized) > MAX_BIGINT) {
        throw new ValidationError('ID do equipamento inválido.');
    }

    return normalized;
}
function validateActor(actor) {
    if (!actor || typeof actor !== 'object') {
        throw new ValidationError(
            'Usuário responsável pela operação não informado.'
        );
    }

    if (
        typeof actor.userId !== 'string' ||
        !/^[1-9]\d*$/.test(actor.userId) ||
        BigInt(actor.userId) > MAX_BIGINT
    ) {
        throw new ValidationError(
            'ID do usuário responsável inválido.'
        );
    }

    return {
        userId: actor.userId,
        ipAddress: actor.ipAddress || null
    };
}

function validateData(data, existing = null) {
    if (
        !data ||
        typeof data !== 'object' ||
        Array.isArray(data)
    ) {
        throw new ValidationError('Dados do equipamento inválidos.');
    }

    for (const field of Object.keys(data)) {
        if (!ALLOWED_FIELDS.has(field)) {
            throw new ValidationError(`Campo não permitido: ${field}`);
        }
    }

    const value = (field, fallback) =>
        Object.prototype.hasOwnProperty.call(data, field)
            ? data[field]
            : fallback;

    const rawName = value('name', existing?.name ?? '');
    const rawHost = value('host', existing?.host ?? '');
    const rawUsername = value('username', existing?.username ?? '');

    const description = value(
        'description',
        existing?.description ?? ''
    );

    const port = value('port', existing?.port ?? 8291);
    const favorite = value('favorite', existing?.favorite ?? false);

    // Verifica os tipos antes de chamar trim().
    if (typeof rawName !== 'string') {
        throw new ValidationError(
            'Nome deve ser um texto válido.'
        );
    }

    if (typeof rawHost !== 'string') {
        throw new ValidationError(
            'Host deve ser um texto válido.'
        );
    }

    if (typeof rawUsername !== 'string') {
        throw new ValidationError(
            'Usuário do MikroTik inválido.'
        );
    }

    const name = rawName.trim();
    const host = rawHost.trim();
    const username = rawUsername.trim();

    if (name.length < 1 || name.length > 150) {
        throw new ValidationError(
            'Nome deve ter entre 1 e 150 caracteres.'
        );
    }

    if (host.length < 1 || host.length > 255) {
        throw new ValidationError(
            'Host deve ter entre 1 e 255 caracteres.'
        );
    }

    if (username.length < 1 || username.length > 150) {
        throw new ValidationError(
            'Usuário do MikroTik inválido.'
        );
    }

    if (
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535
    ) {
        throw new ValidationError(
            'Porta deve estar entre 1 e 65535.'
        );
    }

    if (
        typeof description !== 'string' ||
        description.length > MAX_DESCRIPTION_LENGTH
    ) {
        throw new ValidationError(
            'Descrição deve ser um texto com no máximo 2000 caracteres.'
        );
    }

    if (typeof favorite !== 'boolean') {
        throw new ValidationError(
            'Favorito deve ser verdadeiro ou falso.'
        );
    }

    let password = null;

    if (Object.prototype.hasOwnProperty.call(data, 'password')) {
        if (
            data.password !== null &&
            typeof data.password !== 'string'
        ) {
            throw new ValidationError(
                'Senha do equipamento inválida.'
            );
        }

        if (
            typeof data.password === 'string' &&
            data.password.length > 0
        ) {
            password = data.password;
        }
    }

    return {
        name,
        host,
        port,
        username,
        description,
        favorite,
        password
    };
}

async function registerAudit(
    client,
    actor,
    action,
    entityId,
    details = {}
) {
    await client.query(
        `INSERT INTO audit_logs
            (actor_user_id, action, entity_type, entity_id, details, ip_address)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
            actor.userId,
            action,
            'equipment',
            entityId,
            JSON.stringify(details),
            actor.ipAddress
        ]
    );
}

function publicEquipment(row) {
    if (!row) return null;

    return {
        id: row.id,
        name: row.name,
        host: row.host,
        port: row.port,
        username: row.username,
        description: row.description,
        favorite: row.favorite,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        ...(row.provisioning_reservation_id != null ? { transport: 'isolated', administrativeAccess: false } : {}),
        ...(row.lifecycle_status != null ? { lifecycleStatus: row.lifecycle_status, reservationId: row.provisioning_reservation_id == null ? null : String(row.provisioning_reservation_id) } : {})
    };
}

async function listEquipments() {
    const result = await pool.query(
        `SELECT e.id,e.name,e.host,e.port,e.username,e.description,e.favorite,e.created_at,e.updated_at,e.provisioning_reservation_id,
            ${lifecycleStatus} AS lifecycle_status
         FROM equipments e
         ${lifecycleJoins}
         ORDER BY e.favorite DESC, LOWER(e.name) ASC`
    );

    return result.rows.map(publicEquipment);
}

async function getEquipmentById(id) {
    const equipmentId = validateId(id);

    const result = await pool.query(
        `SELECT e.id,e.name,e.host,e.port,e.username,e.description,e.favorite,e.created_at,e.updated_at,e.provisioning_reservation_id,
            ${lifecycleStatus} AS lifecycle_status
         FROM equipments e
         ${lifecycleJoins}
         WHERE e.id = $1`,
        [equipmentId]
    );

    return publicEquipment(result.rows[0]);
}

async function getEquipmentCredentials(id) {
    const equipmentId = validateId(id);

    const result = await pool.query(
        `SELECT
            host,
            port,
            username,
            password_ciphertext,
            password_nonce,
            password_auth_tag,
            provisioning_reservation_id
         FROM equipments
         WHERE id = $1`,
        [equipmentId]
    );

    const equipment = result.rows[0];

    if (!equipment) {
        return null;
    }

    if (equipment.provisioning_reservation_id != null) {
        const conflict = new Error('Acesso administrativo exige o gateway gerenciado.');
        conflict.statusCode = 409;
        throw conflict;
    }
    let password = null;

    if (equipment.password_ciphertext !== null) {
        password = decryptPassword({
            ciphertext: equipment.password_ciphertext,
            nonce: equipment.password_nonce,
            authTag: equipment.password_auth_tag
        });
    }

    return {
        host: equipment.host,
        port: equipment.port,
        username: equipment.username,
        password
    };
}

async function createEquipment(data, actorData) {
    const actor = validateActor(actorData);
    const equipment = validateData(data);

    const encrypted = equipment.password
        ? encryptPassword(equipment.password)
        : null;

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const result = await client.query(
            `INSERT INTO equipments (
                name,
                host,
                port,
                username,
                description,
                favorite,
                password_ciphertext,
                password_nonce,
                password_auth_tag
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            RETURNING
                id,
                name,
                host,
                port,
                username,
                description,
                favorite,
                created_at,
                updated_at,
                provisioning_reservation_id`,
            [
                equipment.name,
                equipment.host,
                equipment.port,
                equipment.username,
                equipment.description,
                equipment.favorite,
                encrypted?.ciphertext ?? null,
                encrypted?.nonce ?? null,
                encrypted?.authTag ?? null
            ]
        );

        const created = result.rows[0];

        await registerAudit(
            client,
            actor,
            'equipment.create',
            created.id,
            { name: created.name }
        );

        await client.query('COMMIT');

        return publicEquipment(created);
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505' && error.constraint === 'equipments_provisioning_reserved_host') {
            const conflict = new Error('Endereço reservado para provisionamento.');
            conflict.statusCode = 409;
            throw conflict;
        }
        throw error;
    } finally {
        client.release();
    }
}

async function updateEquipment(id, data, actorData) {
    const equipmentId = validateId(id);
    const actor = validateActor(actorData);

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const currentResult = await client.query(
            `SELECT
                id,
                name,
                host,
                port,
                username,
                description,
                favorite,
                provisioning_reservation_id
             FROM equipments
             WHERE id = $1
             FOR UPDATE`,
            [equipmentId]
        );

        const current = currentResult.rows[0];

        if (!current) {
            await client.query('ROLLBACK');
            return null;
        }

        if (current.provisioning_reservation_id != null &&
            ['host','port','username','password'].some(key=>Object.hasOwn(data,key) &&
                (key==='password'?data[key]!=null&&data[key]!=='':data[key]!==current[key]))) {
            const conflict = new Error('Configuração administrativa gerenciada exige fluxo próprio.');
            conflict.statusCode=409;
            throw conflict;
        }
        const equipment = validateData(data, current);

        const encrypted = equipment.password
            ? encryptPassword(equipment.password)
            : null;

        const result = await client.query(
            `UPDATE equipments
             SET
                name = $1,
                host = $2,
                port = $3,
                username = $4,
                description = $5,
                favorite = $6,
                password_ciphertext = CASE
                    WHEN $7::BOOLEAN THEN $8
                    ELSE password_ciphertext
                END,
                password_nonce = CASE
                    WHEN $7::BOOLEAN THEN $9
                    ELSE password_nonce
                END,
                password_auth_tag = CASE
                    WHEN $7::BOOLEAN THEN $10
                    ELSE password_auth_tag
                END
             WHERE id = $11
             RETURNING
                id,
                name,
                host,
                port,
                username,
                description,
                favorite,
                created_at,
                updated_at,
                provisioning_reservation_id`,
            [
                equipment.name,
                equipment.host,
                equipment.port,
                equipment.username,
                equipment.description,
                equipment.favorite,
                Boolean(encrypted),
                encrypted?.ciphertext ?? null,
                encrypted?.nonce ?? null,
                encrypted?.authTag ?? null,
                equipmentId
            ]
        );

        const updated = result.rows[0];

        await registerAudit(
            client,
            actor,
            'equipment.update',
            updated.id,
            { name: updated.name }
        );

        await client.query('COMMIT');

        return publicEquipment(updated);
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505' && error.constraint === 'equipments_provisioning_reserved_host') {
            const conflict = new Error('Endereço reservado para provisionamento.');
            conflict.statusCode = 409;
            throw conflict;
        }
        throw error;
    } finally {
        client.release();
    }
}

async function deleteEquipment(id, actorData) {
    const equipmentId = validateId(id);
    const actor = validateActor(actorData);

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const current = await client.query('SELECT provisioning_reservation_id FROM equipments WHERE id=$1 FOR UPDATE',[equipmentId]);
        if (current.rows[0]?.provisioning_reservation_id != null) {
            const conflict=new Error('Equipamento gerenciado exige desprovisionamento controlado.');
            conflict.statusCode=409;
            throw conflict;
        }
        const result = await client.query(
            `DELETE FROM equipments
             WHERE id = $1
             RETURNING id, name`,
            [equipmentId]
        );

        const deleted = result.rows[0];

        if (!deleted) {
            await client.query('ROLLBACK');
            return false;
        }

        await registerAudit(
            client,
            actor,
            'equipment.delete',
            deleted.id,
            { name: deleted.name }
        );

        await client.query('COMMIT');

        return true;
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505' && error.constraint === 'equipments_provisioning_reserved_host') {
            const conflict = new Error('Endereço reservado para provisionamento.');
            conflict.statusCode = 409;
            throw conflict;
        }
        throw error;
    } finally {
        client.release();
    }
}

module.exports = {
    listEquipments,
    getEquipmentById,
    getEquipmentCredentials,
    createEquipment,
    updateEquipment,
    deleteEquipment
};
