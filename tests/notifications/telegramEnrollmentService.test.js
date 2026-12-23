'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {createRecipientVault}=require('../../src/modules/notifications/recipientVault');
const {challengeDigest}=require('../../src/modules/notifications/recipientProofService');
const {createTelegramEnrollmentService}=require('../../src/modules/notifications/telegram/telegramEnrollmentService');
function fixture({active=true,available=true,expired=true,duplicate=false,failCommit=false,failSend=false}={}){
 const vault=createRecipientVault({encryptionKey:randomBytes(32),lookupKey:randomBytes(32)});
 const sealed=vault.seal({userId:'9',channel:'telegram',destination:'12345'});
 const calls=[],sent=[];
 const client={async query(sql,args){
  calls.push({sql,args});
  if(sql==='COMMIT'&&failCommit)throw Error('commit failed');
  if(sql.includes('FROM public.users'))return {rows:active?[{id:'9'}]:[]};
  if(sql.includes('INSERT INTO public.notification_recipients'))return {rows:duplicate?[]:[{id:'15'}]};
  if(sql.includes('SELECT destination_ciphertext'))return {rows:available?[{
   destination_ciphertext:sealed.destinationCiphertext,
   destination_nonce:sealed.destinationNonce,destination_tag:sealed.destinationTag
  }]:[]};
  if(sql.includes('UPDATE public.notification_recipient_proofs'))return {rowCount:expired?1:0};
  return {rows:[],rowCount:1};
 },release(){calls.push({sql:'release'});}};
 const service=createTelegramEnrollmentService({vault,pool:{connect:async()=>client},
  telegram:{async sendMessage(message){
   assert.equal(calls.at(-1).sql,'release');
   sent.push(message);
   if(failSend)throw Error(message.text);
  }}});
 return {service,calls,sent};
}
const enrollArgs={actorUserId:'9',chatId:'12345'};
const renewArgs={actorUserId:'9',recipientId:'15'};
function verifySecret(f,result,sqlFragment){
 const token=f.sent[0].text.match(/\/confirm 15 ([A-Za-z0-9_-]{43})/)[1];
 const digest=challengeDigest(token).toString('hex');
 assert.ok(f.calls.find(x=>x.sql.includes(sqlFragment)).args.includes(digest));
 assert.ok(!JSON.stringify(f.calls).includes(token));
 assert.ok(!JSON.stringify(result).includes(token));
 assert.ok(!JSON.stringify(result).includes('12345'));
}
test('Enrollment commits before sending challenge and returns only metadata',async()=>{
 const f=fixture(),result=await f.service.enroll(enrollArgs);
 assert.deepEqual(result,{status:'challenge_sent',recipientId:'15'});
 assert.equal(f.sent[0].chatId,'12345');
 verifySecret(f,result,'INSERT INTO public.notification_recipient_proofs');
});
test('No send on failed commit',async()=>{
 const f=fixture({failCommit:true});
 await assert.rejects(f.service.enroll(enrollArgs),/transaction failed/);
 assert.equal(f.sent.length,0);
 assert.ok(f.calls.some(x=>x.sql==='ROLLBACK'));
});
test('Uncertain transport result neither leaks challenge nor retries',async()=>{
 const f=fixture({failSend:true});
 const result=await f.service.enroll(enrollArgs);
 assert.deepEqual(result,{status:'challenge_delivery_unconfirmed',recipientId:'15'});
 assert.equal(f.sent.length,1);
 verifySecret(f,result,'INSERT INTO public.notification_recipient_proofs');
});
test('Existing recipient is not sent a new challenge',async()=>{
 const f=fixture({duplicate:true});
 assert.equal((await f.service.enroll(enrollArgs)).status,'already_registered');
 assert.equal(f.sent.length,0);
});
test('Group enrollment rejected before database work',async()=>{
 const f=fixture();
 await assert.rejects(f.service.enroll({...enrollArgs,chatId:'-12345'}),/Private chat required/);
 assert.equal(f.calls.length,0);
});
test('Renewal replaces expired digest and audits without secrets',async()=>{
 const f=fixture(),result=await f.service.renew(renewArgs);
 assert.deepEqual(result,{status:'challenge_sent',recipientId:'15'});
 verifySecret(f,result,'UPDATE public.notification_recipient_proofs');
 assert.ok(f.calls.some(x=>x.sql.includes('notifications.recipient.proof_renewed')));
});
test('Live challenge cannot be renewed',async()=>{
 const f=fixture({expired:false});
 assert.equal((await f.service.renew(renewArgs)).status,'not_available');
 assert.equal(f.sent.length,0);
});
test('Inactive user or unavailable recipient cannot renew',async()=>{
 for(const options of [{active:false},{available:false}]){
  const f=fixture(options);
  assert.equal((await f.service.renew(renewArgs)).status,'not_available');
  assert.equal(f.sent.length,0);
 }
});
