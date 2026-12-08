const pool = require('../../../config/database');
const { performance } = require('node:perf_hooks');
const { readLockReuse } = require('./engineConfig');

const MONITORING_LOCK_ID = 704006;
const stats = {
    connectCount: 0, connectMs: 0, acquired: 0, busy: 0,
    acquireMs: 0, unlockCount: 0, unlockMs: 0,
    returned: 0, discarded: 0, lost: 0, errors: 0
};

function getLockStats() {
    return { ...stats };
}

async function acquireMonitoringLock(
    database = pool,
    onLost = () => {},
    lockId = MONITORING_LOCK_ID,
    { reuse = readLockReuse() } = {}
) {
    // Apenas locks negativos de equipamento; o lock global continua dedicado.
    const canReuse = reuse === true && /^-[1-9]\d*$/.test(String(lockId));
    const connectStarted = performance.now();
    let client;
    try {
        client = await database.connect();
    } catch (error) {
        stats.errors++;
        throw error;
    } finally {
        stats.connectCount++;
        stats.connectMs += performance.now() - connectStarted;
    }

    let acquired = false;
    let lost = false;
    let releasing = false;
    let disposed = false;

    function handleLoss() {
        if (disposed || lost) return;
        lost = true;
        stats.lost++;
        // Durante a liberação não há mais trabalho protegido em execução.
        if (acquired && !releasing) onLost();
    }

    client.on('error', handleLoss);
    client.on('end', handleLoss);

    function dispose(reusable = false) {
        if (disposed) return;
        disposed = true;
        client.removeListener('error', handleLoss);
        client.removeListener('end', handleLoss);
        // Nunca reutilizar sessão após erro, perda ou estado não confirmado.
        const discard = !reusable || lost;
        if (discard) stats.discarded++;
        else stats.returned++;
        client.release(discard);
    }

    try {
        const started = performance.now();
        let result;
        try {
            result = await client.query(`
                SELECT pg_try_advisory_lock($1::BIGINT) AS acquired
            `, [lockId]);
        } finally {
            stats.acquireMs += performance.now() - started;
        }
        if (lost) throw new Error('Conexão do lock perdida durante inicialização.');
        if (result.rows[0]?.acquired !== true) {
            stats.busy++;
            dispose();
            return null;
        }
        acquired = true;
        stats.acquired++;

        return {
            async release() {
                if (releasing || disposed) return;
                releasing = true;
                let reusable = false;
                try {
                    if (!lost) {
                        const started = performance.now();
                        try {
                            const result = await client.query(`
                                SELECT pg_advisory_unlock($1::BIGINT) AS released
                            `, [lockId]);
                            if (lost || result.rows[0]?.released !== true) {
                                throw new Error('Não foi possível confirmar a liberação do lock.');
                            }
                            if (canReuse) {
                                // Confirma que não sobrou nenhum advisory lock
                                // (inclusive uma aquisição reentrante) na sessão.
                                const check = await client.query(`
                                    SELECT NOT EXISTS (
                                        SELECT 1 FROM pg_locks
                                        WHERE locktype = 'advisory'
                                          AND pid = pg_backend_pid()
                                          AND granted
                                    ) AS clean
                                `);
                                if (lost || check.rows[0]?.clean !== true) {
                                    throw new Error('Sessão do lock não está limpa.');
                                }
                                reusable = true;
                            }
                        } finally {
                            stats.unlockCount++;
                            stats.unlockMs += performance.now() - started;
                        }
                    }
                } catch (error) {
                    stats.errors++;
                    throw error;
                } finally {
                    dispose(reusable);
                }
            }
        };
    } catch (error) {
        stats.errors++;
        dispose();
        throw error;
    }
}

module.exports = { MONITORING_LOCK_ID, acquireMonitoringLock, getLockStats };
