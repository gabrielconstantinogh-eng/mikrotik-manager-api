const {
    ProvisioningError, TOKEN_TTL_MINUTES, validateId, validateRequest,
    validatePage, issueToken, hashToken, validatePublicKey
} = require('./provisioningValidation');

const { deploymentProfile, profileAddress } = require('../../config/deploymentProfile');

const PUBLIC_COLUMNS = `
    id::TEXT AS id, host(address) AS address, name, description,
    created_by::TEXT AS created_by, state,
    CASE WHEN state = 'reserved' AND token_expires_at <= clock_timestamp()
         THEN 'expired' ELSE state END AS status,
    token_expires_at, key_received_at, cancelled_at, created_at, updated_at
`;

function conflict(code, message) {
    return new ProvisioningError(409, code, message);
}

async function transaction(pool, work) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch { /* preserve original error */ }
        throw error;
    } finally {
        client.release();
    }
}

async function audit(client, actor, action, row) {
    await client.query(`
        INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, details, ip_address)
        VALUES ($1, $2, 'provisioning', $3, $4::JSONB, $5)
    `, [actor?.userId ?? null, action, row.id,
        JSON.stringify({ address: row.address, state: row.state }),
        actor?.ipAddress ?? null]);
}

function createProvisioningService(pool, { profile = process.env.MKM_DEPLOYMENT_PROFILE ?? 'lab' } = {}) {
    const selected = deploymentProfile(profile);
    async function reserve(data, actor, { afterReserve } = {}) {
        const { name, description } = validateRequest(data);
        const userId = validateId(actor?.userId);
        const { token, hash } = issueToken();
        return transaction(pool, async client => {
            // Serialize with legacy equipment writes and concurrent reservations.
            await client.query("SET LOCAL lock_timeout = '5s'");
            await client.query('LOCK TABLE equipments IN SHARE ROW EXCLUSIVE MODE');
            const available = await client.query(`
                SELECT host(p.address) AS address
                FROM provisioning_address_pool p
                WHERE p.enabled
                  AND p.address <<= $1::cidr
                  AND masklen(p.address) = 32
                  AND NOT EXISTS (
                    SELECT 1 FROM equipments e WHERE trim(e.host) = host(p.address)
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM provisioning_reservations r
                    WHERE r.address = p.address AND r.state IN ('reserved', 'key_received')
                  )
                ORDER BY p.address
                LIMIT 1
                FOR UPDATE OF p
            `, [selected.prefix + '0/24']);
            if (!available.rows[0]) throw conflict('PROVISIONING_POOL_EMPTY',
                'Nenhum endereço liberado para provisionamento.');
            profileAddress(selected.name, available.rows[0].address);
            const result = await client.query(`
                INSERT INTO provisioning_reservations
                    (address, name, description, created_by, token_hash, token_expires_at)
                VALUES ($1::INET, $2, $3, $4, $5, clock_timestamp() + $6::INT * INTERVAL '1 minute')
                RETURNING ${PUBLIC_COLUMNS}
            `, [available.rows[0].address, name, description, userId, hash, TOKEN_TTL_MINUTES]);
            const row = result.rows[0];
            await audit(client, actor, 'provisioning.reserve', row);
            if (afterReserve) await afterReserve(client, row);
            // Plaintext token is returned once; never stored or included in list/get/audit.
            return { ...row, activation_token: token };
        });
    }

    async function list(options) {
        const { limit, offset } = validatePage(options);
        const result = await pool.query(`
            SELECT ${PUBLIC_COLUMNS} FROM provisioning_reservations
            ORDER BY id DESC LIMIT $1 OFFSET $2
        `, [limit + 1, offset]);
        return { items: result.rows.slice(0, limit),
            pagination: { limit, offset, has_more: result.rows.length > limit } };
    }

    async function get(id) {
        const result = await pool.query(`
            SELECT ${PUBLIC_COLUMNS} FROM provisioning_reservations WHERE id = $1
        `, [validateId(id)]);
        return result.rows[0] ?? null;
    }

    async function cancel(id, actor) {
        validateId(id);
        validateId(actor?.userId);
        return transaction(pool, async client => {
            const result = await client.query(`
                UPDATE provisioning_reservations
                SET state = 'cancelled', token_hash = NULL, cancelled_at = clock_timestamp()
                WHERE id = $1 AND state = 'reserved'
                RETURNING ${PUBLIC_COLUMNS}
            `, [id]);
            if (!result.rows[0]) throw conflict('PROVISIONING_NOT_CANCELLABLE',
                'Reserva inexistente ou não cancelável. Chaves recebidas exigem revogação controlada.');
            await audit(client, actor, 'provisioning.cancel', result.rows[0]);
            return result.rows[0];
        });
    }

    // Internal contract only. No public activation endpoint in stage 1.
    // Receiving a key does not install a peer, create an equipment or prove connectivity.
    async function acceptActivation({ id, token, publicKey }) {
        validateId(id);
        const hash = hashToken(token);
        const key = validatePublicKey(publicKey);
        try {
            return await transaction(pool, async client => {
                const result = await client.query(`
                    UPDATE provisioning_reservations
                    SET state = 'key_received', token_hash = NULL,
                        public_key = $3, key_received_at = clock_timestamp()
                    WHERE id = $1 AND token_hash = $2 AND state = 'reserved'
                      AND token_expires_at > clock_timestamp()
                      AND EXISTS (SELECT 1 FROM provisioning_address_pool p
                          WHERE p.address = provisioning_reservations.address AND p.enabled)
                    RETURNING ${PUBLIC_COLUMNS}
                `, [id, hash, key]);
                if (!result.rows[0]) throw conflict('PROVISIONING_ACTIVATION_REJECTED',
                    'Ativação inválida, expirada ou já utilizada.');
                await audit(client, null, 'provisioning.key_received', result.rows[0]);
                return result.rows[0];
            });
        } catch (error) {
            if (error.code === '23505') throw conflict('PROVISIONING_KEY_CONFLICT',
                'Chave pública já associada a uma reserva.');
            throw error;
        }
    }

    return { reserve, list, get, cancel, acceptActivation };
}

module.exports = { createProvisioningService };
