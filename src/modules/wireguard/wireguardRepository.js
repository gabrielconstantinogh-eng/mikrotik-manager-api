const { validateId } = require('../provisioning/provisioningValidation');
const { AgentError } = require('./wireguardAdapter');

const LOCK_ID = 704007;
const ERROR_CODES = new Set(['INVALID_ADDRESS','INVALID_PUBLIC_KEY','INVALID_INTERFACE',
    'INVALID_ALLOWED_IPS','INVALID_PEER_LIST','WG_COMMAND_FAILED','HUB_IDENTITY_MISMATCH',
    'HUB_KEY_CONFLICT','PEER_CONFLICT','ADDRESS_CONFLICT','UNOWNED_PEER','POOL_DISABLED',
    'PEER_CHANGED','VERIFY_FAILED','AGENT_ERROR']);

async function changeDesired(pool, { reservationId, actorId, desired }) {
    validateId(reservationId);
    validateId(actorId);
    if (!['present', 'absent'].includes(desired)) throw new AgentError('INVALID_DESIRED_STATE');
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const reservation = await client.query(
            "SELECT id, state FROM provisioning_reservations WHERE id=$1 FOR UPDATE",
            [reservationId]);
        if (reservation.rows[0]?.state !== 'key_received') throw new AgentError('INVALID_RESERVATION_STATE');
        let result;
        if (desired === 'present') {
            result = await client.query(
                "INSERT INTO provisioning_wireguard_peers(reservation_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING reservation_id",
                [reservationId]);
        } else {
            // Revocation is monotonic. No re-enable or IP release in this stage.
            result = await client.query(
                "UPDATE provisioning_wireguard_peers SET desired_state='absent' WHERE reservation_id=$1 AND desired_state='present' RETURNING reservation_id",
                [reservationId]);
        }
        if (result.rowCount) {
            await client.query(
                "INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,details) VALUES($1,$2,'provisioning',$3,$4::jsonb)",
                [actorId, desired === 'present' ? 'provisioning.peer_requested' : 'provisioning.peer_revocation_requested',
                    reservationId, JSON.stringify({desired_state:desired})]);
        }
        await client.query('COMMIT');
        return Boolean(result.rowCount);
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        throw error;
    } finally { client.release(true); }
}

function createWireguardRepository(client) {
    return {
        async list() {
            const result = await client.query(
                "SELECT w.reservation_id::text AS id, host(r.address) AS address, r.public_key, w.desired_state, w.claimed_at, p.enabled FROM provisioning_wireguard_peers w JOIN provisioning_reservations r ON r.id=w.reservation_id JOIN provisioning_address_pool p ON p.address=r.address WHERE r.state='key_received' ORDER BY w.reservation_id");
            return result.rows;
        },
        async claim(id) {
            const result = await client.query(
                "UPDATE provisioning_wireguard_peers w SET claimed_at=COALESCE(w.claimed_at,clock_timestamp()) FROM provisioning_reservations r JOIN provisioning_address_pool p ON p.address=r.address WHERE w.reservation_id=$1 AND r.id=w.reservation_id AND r.state='key_received' AND p.enabled AND w.desired_state='present' AND w.claimed_at IS NULL RETURNING w.reservation_id",
                [id]);
            return result.rowCount === 1;
        },
        async stillDesired(id, desired) {
            const result = await client.query(
                "SELECT 1 FROM provisioning_wireguard_peers w JOIN provisioning_reservations r ON r.id=w.reservation_id JOIN provisioning_address_pool p ON p.address=r.address WHERE w.reservation_id=$1 AND w.desired_state=$2 AND r.state='key_received' AND ($2='absent' OR (p.enabled AND w.claimed_at IS NOT NULL))",
                [id, desired]);
            return result.rowCount === 1;
        },
        async record(id, desired, observed, errorCode = null) {
            const safe = errorCode === null ? null : ERROR_CODES.has(errorCode) ? errorCode : 'AGENT_ERROR';
            await client.query(
                "UPDATE provisioning_wireguard_peers SET observed_state=$3, error_code=$4, observed_at=clock_timestamp() WHERE reservation_id=$1 AND desired_state=$2",
                [id, desired, observed, safe]);
        }
    };
}

// A dedicated database session provides an additional global exclusion guard.
// The runner also requires a local flock in the deployment command.
async function withAgentLock(pool, callback) {
    const client = await pool.connect();
    let lost = false;
    const onLost = () => { lost = true; };
    client.on('error', onLost);
    client.on('end', onLost);
    const check = () => { if (lost) throw new AgentError('AGENT_LOCK_LOST'); };
    try {
        const result = await client.query('SELECT pg_try_advisory_lock($1::bigint) AS acquired', [LOCK_ID]);
        check();
        if (!result.rows[0]?.acquired) return { busy:true };
        const outcome = await callback(createWireguardRepository(client), check);
        check();
        return outcome;
    } finally {
        client.removeListener('error', onLost);
        client.removeListener('end', onLost);
        // Destroy session to release advisory lock even on errors.
        client.release(true);
    }
}
module.exports = { changeDesired, createWireguardRepository, withAgentLock };
