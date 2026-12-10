// One cycle only; systemd/flock owns local exclusion. Never load API .env.
const { createAgentPool } = require('../src/modules/wireguard/wireguardAgentDatabase');
const { createWireguardAdapter } = require('../src/modules/wireguard/wireguardAdapter');
const { withAgentLock } = require('../src/modules/wireguard/wireguardRepository');
const { reconcileAll } = require('../src/modules/wireguard/wireguardAgent');
const { assertAgentProfile } = require('../src/modules/wireguard/wireguardAgentProfile');

async function main() {
    if (process.env.WIREGUARD_AGENT_ENABLED !== '1') {
        console.log('WireGuard Agent desabilitado.');
        return;
    }
    const profile = assertAgentProfile(process.env);
    const wg = createWireguardAdapter({
        profile: profile?.name,
        name:process.env.WIREGUARD_AGENT_INTERFACE,
        hubPublicKey:process.env.WIREGUARD_AGENT_HUB_PUBLIC_KEY
    });
    const pool = createAgentPool(process.env);
    try {
        if (process.env.WIREGUARD_AGENT_BOOTSTRAP_ENABLED === '1') {
            await pool.query('SELECT public.mkm_bootstrap_expire()');
        }
        const result = await withAgentLock(pool,(repo,check)=>reconcileAll({repo,wg,check}));
        console.log(JSON.stringify(result));
        if (result.error || result.conflict || result.blocked) process.exitCode = 1;
    } finally { await pool.end(); }
}
main().catch(error=>{
    // No secrets or raw DB/child process error output.
    console.error('WireGuard Agent: ciclo não concluído.');
    process.exitCode=1;
});
