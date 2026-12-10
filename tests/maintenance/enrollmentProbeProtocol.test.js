const {test}=require('node:test');const assert=require('node:assert/strict');
const {createServer}=require('node:net');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {PassThrough}=require('node:stream');
const {requestShape,readFrame,callProbe}=require('../../src/modules/maintenance/enrollmentProbeProtocol');
test('closed protocol refuses arbitrary commands, addresses, ids and extra fields',()=>{
 for(const invalid of [{op:'exec',id:'3'},{op:'derive',id:'../3'},{op:'derive',id:'3',file:'/etc/shadow'},{op:'scan',id:'3',host:'127.0.0.1'},{op:'scan',id:'3',host:'10.10.0.4;bad'},{op:'probe',id:'3',host:'10.10.0.4',pin:'bad'}])assert.throws(()=>requestShape(invalid),/PROBE_INPUT/);
 assert.deepEqual(requestShape({op:'derive',id:'3'}),{op:'derive',id:'3'});
});
test('frames reject excess bytes and trailing requests',async()=>{for(const chunk of ['x'.repeat(20),'{}\n{}\n']){const s=new PassThrough();const p=readFrame(s,10);s.end(chunk);await assert.rejects(p,/PROBE_FRAME/);}});
test('actual Unix socket request and response, root-only permissions, refused response',async t=>{
 if(process.getuid()!==0){t.skip('root-owned socket test');return;}
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mkm-probe-test-')),socketPath=path.join(dir,'sock');let refuse=false;
 const server=createServer(async c=>{try{const input=await readFrame(c);assert.deepEqual(input,{op:'derive',id:'3'});c.end(JSON.stringify(refuse?{ok:false}:{ok:true,data:'public-only'})+'\n');}catch{c.destroy();}});
 await new Promise((resolve,reject)=>server.listen(socketPath,resolve).once('error',reject));t.after(()=>{server.close();fs.rmSync(dir,{recursive:true,force:true});});
 fs.chmodSync(socketPath,0o600);assert.equal(await callProbe({op:'derive',id:'3'},{socketPath}), 'public-only');
 refuse=true;await assert.rejects(callProbe({op:'derive',id:'3'},{socketPath}),/PROBE_REFUSED/);
 fs.chmodSync(socketPath,0o666);await assert.rejects(callProbe({op:'derive',id:'3'},{socketPath}),/PROBE_SOCKET/);
});
