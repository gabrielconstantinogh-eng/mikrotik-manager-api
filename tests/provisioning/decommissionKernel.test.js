const {test}=require('node:test');const assert=require('node:assert/strict');const {execFileSync}=require('node:child_process');const {readlinkSync,mkdtempSync,writeFileSync,rmSync}=require('node:fs');const {tmpdir}=require('node:os');const {join}=require('node:path');const {assertAbsent}=require('../../src/modules/provisioning/lifecycleOperator');
test('kernel attestation refuses old key and overlapping routes, succeeds after removal',{skip:process.env.MKM_DECOMMISSION_KERNEL_TEST!=='1'},()=>{
 assert.notEqual(readlinkSync('/proc/self/ns/net'),readlinkSync('/proc/1/ns/net'));
 const ip=(...a)=>execFileSync('/usr/sbin/ip',a,{encoding:'utf8'});const wg=(...a)=>execFileSync('/usr/bin/wg',a,{encoding:'utf8'});
 assert.deepEqual(JSON.parse(ip('-j','link','show')).map(x=>x.ifname),['lo']);
 const d=mkdtempSync(join(tmpdir(),'mkm-decommission-kernel-'));const pub=()=>execFileSync('/usr/bin/wg',['pubkey'],{input:wg('genkey'),encoding:'utf8'}).trim();
 try {const f=join(d,'key');writeFileSync(f,wg('genkey'),{mode:0o600});ip('link','add','mkm-hub','type','wireguard');wg('set','mkm-hub','private-key',f);const old=pub(),other=pub(),inspect=()=>wg('show','mkm-hub','allowed-ips');
 wg('set','mkm-hub','peer',old,'allowed-ips','10.10.0.5/32');assert.throws(()=>assertAbsent(inspect(),old,'10.10.0.5'));
 wg('set','mkm-hub','peer',old,'remove');wg('set','mkm-hub','peer',other,'allowed-ips','10.10.0.0/24');assert.throws(()=>assertAbsent(inspect(),old,'10.10.0.5'));
 wg('set','mkm-hub','peer',other,'allowed-ips','10.10.0.6/32');assert.doesNotThrow(()=>assertAbsent(inspect(),old,'10.10.0.5'));
 }finally{try{ip('link','del','mkm-hub')}catch{}rmSync(d,{recursive:true,force:true});}
});
