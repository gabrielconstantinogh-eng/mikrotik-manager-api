
const pool = require('../../../config/database');

const MONITORING_LOCK_ID = 704006;

async function acquireMonitoringLock(
    database = pool,
    onLost = () => {},
    lockId = MONITORING_LOCK_ID
) {
    const client = await database.connect();

    let acquired = false;
    let lost = false;
    let closed = false;

    function handleLoss() {
        if (closed || lost) {
            return;
        }

        lost = true;

        if (acquired) {
            onLost();
        }
    }

    client.on('error', handleLoss);
    client.on('end', handleLoss);

    function dispose() {
        client.removeListener('error', handleLoss);
        client.removeListener('end', handleLoss);

        // Encerra a sessão dedicada, sem devolvê-la
        // ao conjunto de conexões reutilizáveis.
        client.release(true);
    }

    try {
        const result = await client.query(`
            SELECT pg_try_advisory_lock(
                $1::BIGINT
            ) AS acquired
        `, [lockId]);

        if (lost) {
            throw new Error(
                'Conexão do lock perdida durante inicialização.'
            );
        }

        if (result.rows[0]?.acquired !== true) {
            closed = true;
            dispose();

            return null;
        }

        acquired = true;

        return {
            async release() {
                if (closed) {
                    return;
                }

                closed = true;

                try {
                    if (!lost) {
                        const result = await client.query(`
                            SELECT pg_advisory_unlock(
                                $1::BIGINT
                            ) AS released
                        `, [lockId]);

                        if (result.rows[0]?.released !== true) {
                            throw new Error(
                                'Não foi possível confirmar a liberação do lock.'
                            );
                        }
                    }
                } finally {
                    dispose();
                }
            }
        };

    } catch (error) {
        closed = true;
        dispose();

        throw error;
    }
}

module.exports = {
    MONITORING_LOCK_ID,
    acquireMonitoringLock
};