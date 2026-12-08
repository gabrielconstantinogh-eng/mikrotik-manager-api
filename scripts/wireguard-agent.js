// One cycle only. No automatic startup or host installation in stage 2.
// Use the documented flock wrapper; never run multiple writers on one hub.
require('dotenv').config();
const { createWireguardAdapter } = require('../src/modules/wireguard/wireguardAdapter');
const { withAgentLock } = require('../src/modules/wireguard/wireguardRepository');
const { reconcileAll } = require('../src/modules/wireguard/wireguardAgent');

async function main() {
    if (process.env.WIREGUARD_AGENT_ENABLED !== '1') {
        console.log('WireGuard Agent desabilitado.');
        return;
    }
    const wg = createWireguardAdapter({
        name:process.env.WIREGUARD_AGENT_INTERFACE,
        hubPublicKey:process.env.WIREGUARD_AGENT_HUB_PUBLIC_KEY
    });
    const pool = require('../src/config/database');
    try {
        const result = await withAgentLock(pool,(repo,check)=>reconcileAll({repo,wg,check}));
        console.log(JSON.stringify(result));
    } finally { await pool.end(); }
}
main().catch(error=>{
    // No secrets or raw DB/child process error output.
    console.error('WireGuard Agent: ciclo não concluído.');
    process.exitCode=1;
});
