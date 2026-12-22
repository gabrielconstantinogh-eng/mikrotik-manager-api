// Configuração experimental opt-in; padrões preservam a revisão homologada.
function integer(value, fallback, min, max, name) {
    const raw = value === undefined ? String(fallback) : String(value);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < min || Number(raw) > max) {
        throw new Error('Configuração inválida: ' + name);
    }
    return Number(raw);
}
function readPoolMax(env = process.env) {
    return integer(env.DB_POOL_MAX, 10, 10, 40, 'DB_POOL_MAX');
}
function readLockReuse(env = process.env) {
    return integer(env.MONITORING_REUSE_LOCK_CONNECTIONS, 0, 0, 1, 'MONITORING_REUSE_LOCK_CONNECTIONS') === 1;
}
function readEngineConfig(env = process.env) {
    readLockReuse(env);
    const workers = integer(env.MONITORING_WORKERS, 3, 1, 12, 'MONITORING_WORKERS');
    const tickMs = integer(env.MONITORING_TICK_MS, 2000, 250, 5000, 'MONITORING_TICK_MS');
    const startCadence = integer(env.MONITORING_START_CADENCE, 0, 0, 1, 'MONITORING_START_CADENCE') === 1;
    const pingParallel = integer(env.MONITORING_PARALLEL_PING, 0, 0, 1, 'MONITORING_PARALLEL_PING') === 1;
    const wanDiagnostics = integer(env.MONITORING_WAN_DIAGNOSTICS, 0, 0, 1, 'MONITORING_WAN_DIAGNOSTICS') === 1;
    // Um lock global, um lock por equipamento, até uma conexão
    // adicional por worker para transações, mais três vagas livres.
    if (readPoolMax(env) < 2 * workers + 4) {
        throw new Error('DB_POOL_MAX insuficiente para MONITORING_WORKERS');
    }
    return Object.freeze({ workers, tickMs, startCadence, pingParallel, wanDiagnostics });
}
function nextAnchor(started, finished, interval, startCadence) {
    if (!startCadence) return finished;
    // Cadência a partir do início, sem rajadas de catch-up. Quando
    // uma coleta demora além do intervalo, aguarda pelo menos 500ms.
    return Math.max(started, finished + Math.min(500, interval) - interval);
}
module.exports = { readEngineConfig, readPoolMax, readLockReuse, nextAnchor };
