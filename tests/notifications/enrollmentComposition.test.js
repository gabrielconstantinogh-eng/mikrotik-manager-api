'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {composeEnrollment}=require('../../src/modules/notifications/runtime/enrollmentComposition');
test('candidate broker composes from six protected credential files without network or DB',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mkm-enrollment-compose-'));
 try{
  const values={'vault-encryption':Buffer.alloc(32,1).toString('base64'),'vault-lookup':Buffer.alloc(32,2).toString('base64'),'telegram-token':'12345:fixture_token_not_real_123456','telegram-bot-id':'12345','brevo-key':'fixture_brevo_not_real_123456','brevo-sender':'sender@example.org'};
  for(const [name,value] of Object.entries(values))fs.writeFileSync(path.join(dir,name),value,{mode:0o600});
  const compose=()=>composeEnrollment({directory:dir,pool:{query:()=>assert.fail('unexpected database query')},
   telegramFactory:({token})=>{assert.equal(token,values['telegram-token']);return {getMe:()=>assert.fail(),sendMessage:()=>assert.fail()};},
   brevoFactory:({apiKey,senderEmail})=>{assert.equal(apiKey,values['brevo-key']);assert.equal(senderEmail,values['brevo-sender']);return {sendMessage:()=>assert.fail()};}});
  assert.equal(compose().listening,false);
  fs.chmodSync(path.join(dir,'brevo-key'),0o644);
  assert.throws(compose);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
