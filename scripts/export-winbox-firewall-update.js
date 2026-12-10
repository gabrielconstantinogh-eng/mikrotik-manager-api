'use strict';
// Offline exporter. Input comes from a trusted DBA's read-only inventory
// query; never accept credentials, commands or destinations from HTTP.
const fs=require('node:fs');
const {generateWinboxUpdateScript}=require('../src/modules/gateway/routerWinboxFirewall');
try {
    const input=fs.readFileSync(0,'utf8');
    if(Buffer.byteLength(input)>2048)throw Error('INVALID_TARGET');
    const target=JSON.parse(input);
    if(!target || typeof target!=='object' || Array.isArray(target) ||
        Object.keys(target).sort().join(',')!=='host,id,public_key')throw Error('INVALID_TARGET');
    process.stdout.write(generateWinboxUpdateScript(target));
} catch {
    process.stderr.write('MKM: alvo de atualizacao WinBox invalido\n');
    process.exitCode=1;
}
