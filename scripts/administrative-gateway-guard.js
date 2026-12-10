'use strict';

// Socket-activated inspection only. No DB, credentials, network dial or writes.
const fs = require('node:fs');
const { createKernelGuard, assertNamespace } = require('../src/modules/gateway/gatewayKernelGuard');
const { serveGuard } = require('../src/modules/gateway/gatewayGuardProtocol');

function assertGuardPrivileges(status, uid, euid) {
    if (!Number.isInteger(uid) || uid <= 0 || uid !== euid
        || !/^NoNewPrivs:\s+1$/m.test(status)) throw Error('GUARD_PRIVILEGES');
    const netAdmin = 1n << 12n;
    for (const field of ['CapInh','CapPrm','CapEff','CapBnd','CapAmb']) {
        const match = new RegExp('^'+field+':\\s+([0-9a-fA-F]+)$','m').exec(status);
        if (!match) throw Error('GUARD_PRIVILEGES');
        const mask = BigInt('0x'+match[1]);
        if ((mask & ~netAdmin) !== 0n) throw Error('GUARD_PRIVILEGES');
        if (['CapPrm','CapEff','CapBnd'].includes(field) && mask !== netAdmin) {
            throw Error('GUARD_PRIVILEGES');
        }
    }
}

async function main() {
    if (process.env.MKM_GATEWAY_GUARD_ENABLED !== '1') throw Error('GUARD_DISABLED');
    assertGuardPrivileges(fs.readFileSync('/proc/self/status','utf8'),process.getuid(),process.geteuid());
    assertNamespace();
    const guard = createKernelGuard({hubPublicKey:process.env.MKM_GATEWAY_HUB_PUBLIC_KEY});
    process.stdin.on('error', () => {});
    return serveGuard(process.stdin, guard.verifyPeer);
}
function reply(result) {
    process.stdout.on('error', () => process.exit(1));
    process.stdout.write(result, () => process.exit(result === 'OK\n' ? 0 : 1));
}
if (require.main === module) {
    main().then(reply, () => reply('DENIED\n'));
}
module.exports = { assertGuardPrivileges };
