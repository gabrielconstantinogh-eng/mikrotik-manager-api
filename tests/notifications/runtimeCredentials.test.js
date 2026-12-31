'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomBytes}=require('node:crypto');
const {loadRuntimeCredentials}=require('../../src/modules/notifications/runtime/runtimeCredentials');
const {runtimePlan}=require('../../src/modules/notifications/runtime/runtimePlan');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mkm-credentials-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const write=(name,value)=>fs.writeFileSync(path.join(dir,name),value+'\n',{mode:0o400,flag:'wx'});
 write('vault-encryption',randomBytes(32).toString('base64'));write('vault-lookup',randomBytes(32).toString('base64'));
 return {dir,write};
}
test('email credentials use dedicated files and no telegram token',t=>{
 const f=fixture(t);f.write('brevo-key','fixture-key-123456789');f.write('brevo-sender','sender@example.org');
 const c=loadRuntimeCredentials({mode:'email',directory:f.dir});
 assert.equal(c.senderEmail,'sender@example.org');assert.equal(typeof c.vault.open,'function');assert.ok(!('token'in c));
});
test('telegram token identity must match configured bot',t=>{
 const f=fixture(t);f.write('telegram-token','12345:abcdefghijklmnopqrstuvwxyz');f.write('telegram-bot-id','54321');
 assert.throws(()=>loadRuntimeCredentials({mode:'telegram',directory:f.dir}),/identity mismatch/);
});
test('unsafe permissions and symlink refused',t=>{
 const f=fixture(t);f.write('brevo-key','fixture-key-123456789');f.write('brevo-sender','sender@example.org');
 fs.chmodSync(path.join(f.dir,'brevo-key'),0o440);
 assert.throws(()=>loadRuntimeCredentials({mode:'email',directory:f.dir}),/credential unavailable/);
 fs.chmodSync(path.join(f.dir,'brevo-key'),0o644);
 assert.throws(()=>loadRuntimeCredentials({mode:'email',directory:f.dir}),/credential unavailable/);
 fs.unlinkSync(path.join(f.dir,'brevo-key'));fs.symlinkSync('vault-encryption',path.join(f.dir,'brevo-key'));
 assert.throws(()=>loadRuntimeCredentials({mode:'email',directory:f.dir}),/credential unavailable/);
});
test('maintenance requires no provider or vault secrets; fixed socket role and disabled default',()=>{
 assert.deepEqual(loadRuntimeCredentials({mode:'maintenance'}),{});
 const p=runtimePlan({mode:'digest'});assert.equal(p.enabled,false);
 assert.equal(p.database.host,'/run/postgresql');assert.equal(p.database.user,'mkm_notify_digest');
 assert.throws(()=>runtimePlan({mode:'root'}));assert.throws(()=>runtimePlan({mode:'email',enabled:'true'}));
});
