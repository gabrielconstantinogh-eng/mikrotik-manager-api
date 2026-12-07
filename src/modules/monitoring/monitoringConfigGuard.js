function equipmentLockKey(equipmentId) {
    const id = String(equipmentId);

    if (
        !/^[1-9]\d{0,18}$/.test(id) ||
        BigInt(id) > 9223372036854775807n
    ) {
        throw new Error('ID inválido.');
    }

    return `-${id}`;
}

async function lockConfigWrite(client, equipmentId) {
    const result = await client.query(`
        SELECT pg_try_advisory_xact_lock(
            $1::BIGINT
        ) AS acquired
    `, [equipmentLockKey(equipmentId)]);

    if (result.rows[0]?.acquired !== true) {
        const error = new Error(
            'Coleta em andamento. Tente novamente.'
        );

        error.code = 'MONITOR_CONFIG_BUSY';

        throw error;
    }
}

async function registerMonitoringAudit(
    client,
    actor,
    action,
    entityType,
    entityId,
    details
) {
    await client.query(`
        INSERT INTO audit_logs (
            actor_user_id,
            action,
            entity_type,
            entity_id,
            details,
            ip_address
        )
        VALUES ($1, $2, $3, $4, $5::JSONB, $6)
    `, [
        actor.userId,
        action,
        entityType,
        entityId,
        JSON.stringify(details),
        actor.ipAddress ?? null
    ]);
}

module.exports = {
    equipmentLockKey,
    lockConfigWrite,
    registerMonitoringAudit
};