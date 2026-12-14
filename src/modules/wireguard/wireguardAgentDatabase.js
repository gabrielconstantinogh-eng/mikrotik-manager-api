const { Pool } = require('pg');
const { isAbsolute, normalize } = require('node:path');
const { deploymentProfile } = require('../../config/deploymentProfile');

function agentDatabaseConfig(env) {
    const host = env.WIREGUARD_AGENT_DB_SOCKET;
    const database = env.WIREGUARD_AGENT_DB_NAME;
    const port = env.WIREGUARD_AGENT_DB_PORT || '5432';
    if (typeof host !== 'string' || !isAbsolute(host) || normalize(host) !== host ||
        !/^\/[A-Za-z0-9_./-]+$/.test(host) || host === '/') {
        throw new Error('Socket PostgreSQL do agente inválido.');
    }
    if (typeof database !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(database)) {
        throw new Error('Banco do agente inválido.');
    }
    if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw new Error('Porta inválida.');
    const profile = env.MKM_DEPLOYMENT_PROFILE === undefined
        ? null : deploymentProfile(env.MKM_DEPLOYMENT_PROFILE);
    if (profile && (host !== '/run/postgresql' || database !== profile.database
        || Number(port) !== profile.dbPort)) throw Error('AGENT_PROFILE_DATABASE_MISMATCH');
    return {
        host, database, port: Number(port), user: profile?.agentRole ?? 'mkm_wireguard_agent',
        // Production uses local peer authentication, never the API credentials.
        password: '', ssl: false, max: 1, connectionTimeoutMillis: 5000,
        statement_timeout: 5000, application_name: 'mkm-wireguard-agent',
        options: '-c search_path=pg_catalog,public'
    };
}
function createAgentPool(env) {
    const pool = new Pool(agentDatabaseConfig(env));
    pool.on('error', () => console.error('WireGuard Agent: conexão ociosa perdida.'));
    return pool;
}
module.exports = { agentDatabaseConfig, createAgentPool };
