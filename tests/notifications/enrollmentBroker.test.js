'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createEnrollmentBroker}=require('../../src/modules/notifications/runtime/enrollmentBroker');
const {createRecipientVault}=require('../../src/modules/notifications/recipientVault');
const {challengeDigest}=require('../../src/modules/notifications/recipientProofService');
const vault=createRecipientVault({encryptionKey:Buffer.alloc(32,17),lookupKey:Buffer.alloc(32,23)});
test('broker stores only hash/sealed destination and sends challenge out of band',async()=>{
 let args,mail;
 const broker=createEnrollmentBroker({pool:{query:async(sql,a)=>{args=a;return {rows:[{status:'pending',recipient_id:'5'}]};}},vault,botId:'12345',telegram:{getMe:async()=>({id:'12345'}),sendMessage:async()=>{}},brevo:{sendMessage:async m=>{mail=m;return {status:'accepted'};}}});
 const result=await broker.request({actorUserId:'1',sessionId:'2',channel:'email',destination:'fixture@example.org'});
 assert.deepEqual(result,{status:'challenge_sent',recipientId:'5'});
 const code=mail.text.match(/[A-Za-z0-9_-]{43}/)[0];assert.equal(args[7],challengeDigest(code).toString('hex'));
 assert.ok(Buffer.isBuffer(args[4]));assert.notEqual(args[4].toString(),'fixture@example.org');
 assert.ok(!JSON.stringify(result).includes(code));
});
test('rate denial never sends challenge',async()=>{
 let sends=0;const broker=createEnrollmentBroker({pool:{query:async()=>({rows:[{status:'rate_limited',retry_after_seconds:60}]})},vault,botId:'12345',telegram:{getMe:async()=>({id:'12345'}),sendMessage:async()=>sends++},brevo:{sendMessage:async()=>sends++}});
 assert.deepEqual(await broker.request({actorUserId:'1',sessionId:'2',channel:'telegram',destination:'123'}),{status:'rate_limited',retryAfterSeconds:60});assert.equal(sends,0);
});
