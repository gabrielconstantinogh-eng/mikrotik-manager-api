const { AgentError, address, key, overlaps } = require('./wireguardAdapter');
const { validateId } = require('../provisioning/provisioningValidation');

const CONFLICTS = new Set(['HUB_KEY_CONFLICT','PEER_CONFLICT','ADDRESS_CONFLICT','UNOWNED_PEER','PEER_CHANGED']);
function exact(ips, host) {
    return Array.isArray(ips) && ips.length === 1 && ips[0] === host + '/32';
}
async function reconcilePeer(row, repo, wg, check = () => {}) {
    const id = validateId(row.id);
    const desired = row.desired_state;
    if (!['present','absent'].includes(desired)) throw new AgentError('INVALID_DESIRED_STATE');
    try {
        const host = (wg.validateAddress ?? address)(row.address);
        const peer = key(row.public_key);
        if (peer === wg.hubPublicKey) throw new AgentError('HUB_KEY_CONFLICT');
        check();
        const current = await wg.inspect();
        check();
        const existing = current.get(peer);
        if (desired === 'absent') {
            if (existing !== undefined) {
                if (!row.claimed_at) throw new AgentError('UNOWNED_PEER');
                if (!exact(existing,host)) throw new AgentError('PEER_CHANGED');
                if (!await repo.stillDesired(id,desired)) return 'deferred';
                check();
                await wg.remove(peer,host,check);
            }
            check();
            if ((await wg.inspect()).has(peer)) throw new AgentError('VERIFY_FAILED');
            check();
            await repo.record(id,desired,'absent');
            return 'absent';
        }

        if (!row.enabled) {
            await repo.record(id,desired,'blocked','POOL_DISABLED');
            return 'blocked';
        }
        if (existing !== undefined && !row.claimed_at) throw new AgentError('UNOWNED_PEER');
        if (existing !== undefined && !exact(existing,host)) throw new AgentError('PEER_CHANGED');
        if ([...current].some(([other,ips])=>other!==peer && ips.some(ip=>overlaps(ip,host)))) {
            throw new AgentError('ADDRESS_CONFLICT');
        }
        if (existing === undefined) {
            // Commit intent before touching the kernel. A crash after wg set
            // leaves a durable claim; a later cycle can verify the exact peer.
            if (!row.claimed_at && !await repo.claim(id)) return 'deferred';
            if (!await repo.stillDesired(id,desired)) return 'deferred';
            check();
            await wg.add(peer,host,check);
        }
        check();
        const observed = await wg.inspect();
        check();
        if (!exact(observed.get(peer),host) ||
            [...observed].some(([other,ips])=>other!==peer && ips.some(ip=>overlaps(ip,host)))) {
            throw new AgentError('VERIFY_FAILED');
        }
        await repo.record(id,desired,'installed');
        return 'installed';
    } catch (error) {
        check(); // Database lock loss must stop the entire run, not be recorded as a peer failure.
        const observed = CONFLICTS.has(error.code) ? 'conflict' : 'error';
        await repo.record(id,desired,observed,error.code || 'AGENT_ERROR');
        return observed;
    }
}

async function reconcileAll({ repo, wg, check = () => {} }) {
    const rows = await repo.list();
    // Reservation range has at most 251 addresses; reject corrupted oversized work.
    if (!Array.isArray(rows) || rows.length > 251) throw new AgentError('INVALID_WORK_LIST');
    const counts = { installed:0, absent:0, blocked:0, conflict:0, error:0, deferred:0 };
    for (const row of rows) {
        check();
        const outcome = await reconcilePeer(row,repo,wg,check);
        counts[outcome]++;
    }
    check();
    return { checked:rows.length, ...counts };
}
module.exports = { reconcilePeer, reconcileAll };
