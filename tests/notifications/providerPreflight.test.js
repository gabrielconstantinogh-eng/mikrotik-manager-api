'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {verifyProviders}=require('../../src/modules/notifications/runtime/providerPreflight');
test('provider preflight only fixed read operations and active sender',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mkm-provider-fixture-'));
 try{
  const files={'vault-encryption':Buffer.alloc(32,1).toString('base64'),'vault-lookup':Buffer.alloc(32,2).toString('base64'),'telegram-token':'12345:fixture_token_not_real_123456','telegram-bot-id':'12345','brevo-key':'fixture_brevo_not_real_123456','brevo-sender':'sender@example.org'};
  for(const [k,v] of Object.entries(files))fs.writeFileSync(path.join(dir,k),v,{mode:0o600});
  let webhook='',active=true,brevoFailure=null;const json=x=>new Response(JSON.stringify(x),{status:200});
  const fetchImpl=async(url,o)=>{
   assert.equal(o.redirect,'error');
   if(url.endsWith('/getMe'))return json({ok:true,result:{id:12345,is_bot:true,username:'fixture_bot'}});
   if(url.endsWith('/getWebhookInfo'))return json({ok:true,result:{url:webhook}});
   assert.equal(url,'https://api.brevo.com/v3/senders');assert.equal(o.method,'GET');assert.equal(o.headers['api-key'],files['brevo-key']);
   if(brevoFailure)return new Response(JSON.stringify(brevoFailure),{status:401});
   return json({senders:[{email:'sender@example.org',active}]});
  };
  assert.deepEqual(await verifyProviders({directory:dir,fetchImpl}),{botUsername:'fixture_bot'});
  active=false;await assert.rejects(verifyProviders({directory:dir,fetchImpl}),/BREVO_SENDER_INACTIVE_OR_MISSING/);
  brevoFailure={code:'unauthorized',message:'Unrecognised IP address: synthetic-private-value'};
  await assert.rejects(verifyProviders({directory:dir,fetchImpl}),e=>e.message==='BREVO_SENDER_CHECK'&&e.httpStatus===401&&e.providerCode==='unauthorized'&&e.hint==='IP_RESTRICTION'&&!JSON.stringify(e).includes('synthetic-private-value'));
  brevoFailure={code:'synthetic-secret',message:'synthetic-secret'};
  await assert.rejects(verifyProviders({directory:dir,fetchImpl}),e=>e.providerCode==='UNCLASSIFIED'&&!JSON.stringify(e).includes('synthetic-secret'));
  webhook='https://example.org/hook';await assert.rejects(verifyProviders({directory:dir,fetchImpl}),/BOT_WEBHOOK_ACTIVE_OR_UNKNOWN/);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
