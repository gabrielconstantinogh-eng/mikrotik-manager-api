const {test}=require('node:test');const assert=require('node:assert/strict');
const {runOnce}=require('../../src/modules/maintenance/enrollmentWorker');
const {enrollmentScript}=require('../../src/modules/maintenance/routerEnrollmentScript');
const {generateRouterScript}=require('../../src/modules/bootstrap/routerScript');
const wg=Buffer.alloc(32,5).toString('base64'),hub=Buffer.alloc(32,6).toString('base64'),token=Buffer.alloc(32,7).toString('base64url'),proof=Buffer.alloc(32,8).toString('base64url'),password=Buffer.alloc(32,9).toString('base64url');
const b=Buffer.alloc(51);b.writeUInt32BE(11);b.write('ssh-ed25519',4);b.writeUInt32BE(32,15);b.fill(7,19);const pub='ssh-ed25519 '+b.toString('base64');
const pin='SHA256:'+'A'.repeat(43);
function fixture(phase='verify',lock=true){const calls=[];const job={id:'2',host:'10.10.0.5',wg_key:wg,phase,public_key:phase==='key'?null:pub,identity:phase==='key'?null:'lab'};return {calls,job,client:{async query(sql,args){calls.push([sql,args]);if(sql.includes('pg_try'))return {rows:[{acquired:lock}]};if(sql.includes('_next')||sql.includes('_target'))return {rows:[{target:job}]};if(sql.includes('_publish'))return {rows:[{result:'key_ready'}]};if(sql.includes('_finish'))return {rows:[{result:'ssh_enrolled'}]};return {rows:[]};}}};}
const inspect=async()=>new Map([[wg,['10.10.0.5/32']]]);
test('worker publishes only public key before activation, under agent lock',async()=>{const f=fixture('key');assert.equal(await runOnce(f.client,{inspect,ensureKey:async(id,create)=>{assert.equal(id,'2');assert.equal(create,true);return pub;},probe:()=>assert.fail()}),'key_ready');assert.deepEqual(f.calls.find(([s])=>s.includes('_publish'))[1],['2',pub]);assert.equal(f.calls.at(-1)[0],'COMMIT');});
test('verification requires unchanged key and matching identity, then persists both via one SQL function',async()=>{const f=fixture();assert.equal(await runOnce(f.client,{inspect,ensureKey:async(_,create)=>{assert.equal(create,false);return pub;},probe:async()=>({pin,identity:'lab'}),now:()=>1700000000000}),'ssh_enrolled');assert.deepEqual(f.calls.find(([s])=>s.includes('_finish'))[1],['2',pub,pin,'lab','2023-11-14T22:13:20.000Z']);});
test('wrong peer, key or identity never enrolls',async()=>{for(const deps of [{inspect:async()=>new Map()},{ensureKey:async()=> 'private key'},{probe:async()=>({pin,identity:'other'})}]){const f=fixture();assert.equal(await runOnce(f.client,{inspect,ensureKey:async()=>pub,probe:async()=>({pin,identity:'lab'}),...deps}),'retry');assert.ok(!f.calls.some(([s])=>s.includes('_finish')));}});
test('busy agent lock never touches keys or network',async()=>{const f=fixture('key',false);assert.equal(await runOnce(f.client,{inspect:()=>assert.fail(),ensureKey:()=>assert.fail(),probe:()=>assert.fail()}),'busy');});
test('RouterOS installs maintenance only with flag, before REST report; preflight refuses enabled SSH',()=>{const r={id:'2',address:'10.10.0.5',activation_token:token};const cfg={origin:'https://example.org',endpoint:'192.0.2.20',hubPublicKey:hub,delivery:true};const off=generateRouterScript(r,cfg,proof,password),on=generateRouterScript(r,{...cfg,enrollment:true},proof,password);assert.ok(!off.includes('/maintenance-key'));assert.ok(on.indexOf('SSH existente')<on.indexOf('/interface wireguard add'));assert.ok(on.indexOf('/user ssh-keys import')<on.indexOf('/rest-report'));assert.match(on,/mkm-maintenance-2/);assert.match(on,/password-authentication=no/);assert.ok(!on.includes('PRIVATE KEY'));assert.throws(()=>enrollmentScript({id:'2;bad',host:r.address,password}));});
test('internal endpoint returns only public material, verifies actual socket source and denies invalid tokens',async t=>{
 const {createProofApp}=require('../../src/modules/bootstrap/bootstrapProofApp');
 const {createEnrollmentProof}=require('../../src/modules/maintenance/enrollmentProof');
 const calls=[];const service=createEnrollmentProof({query:async(sql,args)=>{calls.push(args);return {rows:[{result:{status:'key_ready',publicKey:pub,privateKey:'never-return'}}]};}});
 const app=await createProofApp({prove:async()=>({status:'tunnel_proven'}),enrollment:service});t.after(()=>app.close());
 const ask=(payload,remoteAddress='10.10.0.5')=>app.inject({method:'POST',url:'/maintenance-key',payload,remoteAddress});
 const ok=await ask({id:'2',proofToken:proof});assert.equal(ok.statusCode,200);assert.deepEqual(ok.json(),{status:'key_ready',publicKey:pub});assert.equal(calls[0][1],'10.10.0.5');assert.equal(calls[0][2].length,32);
 assert.equal((await ask({id:'2',proofToken:'bad'})).statusCode,400);
 assert.equal((await ask({id:'2',proofToken:proof},'127.0.0.1')).statusCode,403);
 assert.equal(calls.length,1);
});
