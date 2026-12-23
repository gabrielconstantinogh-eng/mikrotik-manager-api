'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createBrevoClient,retryAfter}=require('../../src/modules/notifications/email/brevoClient');
const key='fixture-key-not-a-real-secret';
const message={to:'dest@example.org',subject:'Teste',text:'Texto',html:'<p>Texto</p>'};
function client(fetchImpl){return createBrevoClient({apiKey:key,senderEmail:'sender@example.org',fetchImpl});}
test('Brevo uses fixed HTTPS endpoint and submits one recipient',async()=>{
 const c=client(async(url,opts)=>{
  assert.equal(url,'https://api.brevo.com/v3/smtp/email');assert.equal(opts.redirect,'error');
  assert.equal(opts.headers['api-key'],key);assert.ok(opts.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(opts.body).to,[{email:message.to}]);
  return new Response(JSON.stringify({messageId:'fixture'}),{status:201});
 });
 assert.deepEqual(await c.sendMessage(message),{status:'accepted'});
});
test('Brevo sanitizes credentials and provider errors',async()=>{
 for(const [status,code] of [[400,'REQUEST_REJECTED'],[401,'INVALID_CREDENTIALS_OR_PERMISSION'],[403,'INVALID_CREDENTIALS_OR_PERMISSION'],[500,'UNKNOWN_OUTCOME']]){
  const c=client(async()=>new Response('secret@example.org '+key,{status}));
  await assert.rejects(c.sendMessage(message),e=>e.code===code&&e.message===code&&!e.cause);
 }
});
test('Brevo respects positive Retry-After and validates dates',async()=>{
 const c=client(async()=>new Response('',{status:429,headers:{'retry-after':'75'}}));
 await assert.rejects(c.sendMessage(message),e=>e.code==='RATE_LIMITED'&&e.retryAfter===75);
 assert.equal(retryAfter('0'),undefined);assert.equal(retryAfter('bad'),undefined);
 assert.equal(retryAfter('Wed, 23 Dec 2026 00:01:00 GMT',Date.parse('2026-12-23T00:00:00Z')),60);
});
test('Brevo uncertain outcome when response lacks message ID or transport fails',async()=>{
 for(const impl of [async()=>new Response('{}',{status:201}),async()=>{throw Error(key);}])
  await assert.rejects(client(impl).sendMessage(message),e=>e.code==='UNKNOWN_OUTCOME'&&!e.cause);
});
test('Brevo rejects invalid addressing and header injection before network',async()=>{
 const c=client(async()=>assert.fail('unexpected network'));
 await assert.rejects(c.sendMessage({...message,to:'x@example.org,y@example.org'}));
 await assert.rejects(c.sendMessage({...message,subject:'hello\r\nBcc: victim@example.org'}));
});
