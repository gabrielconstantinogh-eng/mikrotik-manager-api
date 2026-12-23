'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {createRecipientVault}=require('../../src/modules/notifications/recipientVault');
const {createEmailEnrollmentService}=require('../../src/modules/notifications/email/emailEnrollmentService');
function fixture({fail=false,duplicate=false,expired=true}={}){
 const vault=createRecipientVault({encryptionKey:randomBytes(32),lookupKey:randomBytes(32)});
 const sealed=vault.seal({userId:'1',channel:'email',destination:'dest@example.org'});
 const calls=[];let sent;
 const c={async query(sql,args){
  calls.push({sql,args});
  if(sql.includes('SELECT id')&&sql.includes('public.users'))return {rows:[{id:'1'}]};
  if(sql.includes('INSERT INTO public.notification_recipients'))return {rows:duplicate?[]:[{id:'2'}]};
  if(sql.includes('SELECT destination_ciphertext'))return {rows:[{destination_ciphertext:sealed.destinationCiphertext,destination_nonce:sealed.destinationNonce,destination_tag:sealed.destinationTag}]};
  if(sql.includes('UPDATE public.notification_recipient_proofs'))return {rowCount:expired?1:0};
  return {rows:[],rowCount:1};
 },release(){calls.push({sql:'release'});}};
 const service=createEmailEnrollmentService({pool:{connect:async()=>c},vault,brevo:{async sendMessage(m){
  assert.equal(calls.at(-1).sql,'release');assert.ok(calls.some(x=>x.sql==='COMMIT'));sent=m;
  if(fail)throw Error('provider secret');
  return {status:'accepted'};
 }}});
 return {service,calls,get sent(){return sent;}};
}
test('Enrollment sends only after commit, returns no secret or destination',async()=>{
 const f=fixture();const result=await f.service.enroll({actorUserId:'1',email:'dest@example.org'});
 assert.deepEqual(result,{status:'challenge_sent',recipientId:'2'});
 assert.equal(f.sent.to,'dest@example.org');assert.ok(f.sent.html.includes('Confirme'));
 const proof=f.calls.find(x=>x.sql.includes('INSERT INTO public.notification_recipient_proofs'));
 assert.match(proof.args[1],/^[a-f0-9]{64}$/);assert.ok(!f.sent.text.includes(proof.args[1]));
});
test('Uncertain delivery preserves committed proof without automatic resend',async()=>{
 const f=fixture({fail:true});
 assert.deepEqual(await f.service.enroll({actorUserId:'1',email:'dest@example.org'}),{status:'challenge_delivery_unconfirmed',recipientId:'2'});
 assert.ok(!f.calls.some(x=>x.sql==='ROLLBACK'));
});
test('Duplicate enrollment does not send',async()=>{
 const f=fixture({duplicate:true});
 assert.deepEqual(await f.service.enroll({actorUserId:'1',email:'dest@example.org'}),{status:'already_registered'});
 assert.equal(f.sent,undefined);
});
test('Renewal only sends after expired proof is updated',async()=>{
 for(const expired of [false,true]){
  const f=fixture({expired});
  assert.equal((await f.service.renew({actorUserId:'1',recipientId:'2'})).status,expired?'challenge_sent':'not_available');
  assert.equal(Boolean(f.sent),expired);
 }
});
