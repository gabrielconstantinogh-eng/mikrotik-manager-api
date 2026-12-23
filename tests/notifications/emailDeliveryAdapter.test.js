'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {createRecipientVault}=require('../../src/modules/notifications/recipientVault');
const {createEmailDeliveryAdapter}=require('../../src/modules/notifications/email/emailDeliveryAdapter');
const {createDigestDeliveryAdapter}=require('../../src/modules/notifications/digest/digestDeliveryAdapter');
const {buildDailyDigest}=require('../../src/modules/notifications/digest/dailyDigestEngine');
const {createNotificationWorker}=require('../../src/modules/notifications/notificationDeliveryWorker');
const lease={id:'9',token:'10000000-0000-4000-8000-000000000001'};
const payload={channel:'email',eventId:'25',eventAction:'opened',recipientRef:'2'};
const from='2026-12-22T21:00:00Z',to='2026-12-23T21:00:00Z';
function fixture({allowed=true,missing=false,error=null}={}){
 const vault=createRecipientVault({encryptionKey:randomBytes(32),lookupKey:randomBytes(32)});
 const enc=vault.seal({userId:'1',channel:'email',destination:'dest@example.org'});
 const row={user_id:'1',destination_ciphertext:enc.destinationCiphertext,destination_nonce:enc.destinationNonce,destination_tag:enc.destinationTag,
  event_id:'25',equipment_id:'4',interface_id:null,event_type:'equipment_unreachable',severity:'critical',started_at:from,occurred_at:from,
  window_start:from,window_end:to,snapshot:buildDailyDigest({from,to,events:[{eventId:'25',equipmentId:'4',interfaceId:null,eventType:'equipment_unreachable',severity:'critical',startedAt:from,resolvedAt:null}],authorizedEquipmentIds:['4'],historyComplete:true})};
 const calls=[],sent=[];
 const db={async query(sql,args){calls.push({sql,args});return {rows:missing?[]:[row]};}};
 const brevo={async sendMessage(message){sent.push(message);if(error)throw error;return {status:'accepted'};}};
 return {calls,sent,row,db,vault,brevo,authorizeEquipment:async()=>allowed,
  resolveScope:async()=>({historyComplete:true,equipmentIds:allowed===true?['4']:[]})};
}
test('urgent delivery uses live authorized lease, decrypts only recipient and sends safe projection',async()=>{
 const f=fixture();const deliver=createEmailDeliveryAdapter(f);
 assert.deepEqual(await deliver(payload,{lease}),{outcome:'delivered'});
 assert.equal(f.sent[0].to,'dest@example.org');assert.match(f.sent[0].text,/Equipamento: #4/);
 assert.ok(!JSON.stringify(f.sent[0]).includes(lease.token));assert.match(f.calls[0].sql,/p.urgent_enabled/);
});
test('missing lease or nonboolean/denied authorization refuses urgent email',async()=>{
 for(const opts of [{missing:true},{allowed:false},{allowed:{allowed:true}}]){
  const f=fixture(opts);assert.equal((await createEmailDeliveryAdapter(f)(payload,{lease})).outcome,'permanent_failure');
  assert.equal(f.sent.length,0);
 }
});
test('Brevo 429 preserves retry delay and permission error is retryable',async()=>{
 for(const [error,expected] of [[{code:'RATE_LIMITED',retryAfter:60},{outcome:'rate_limited',retryAfterSeconds:60}],
 [{code:'INVALID_CREDENTIALS_OR_PERMISSION'},{outcome:'temporary_failure'}],[{code:'UNKNOWN_OUTCOME'},{outcome:'unknown'}]]){
  const f=fixture({error});assert.deepEqual(await createEmailDeliveryAdapter(f)(payload,{lease}),expected);
 }
});
test('digest delivery checks snapshot scope and uses distinct identity',async()=>{
 for(const allowed of [true,false]){
  const f=fixture({allowed});const result=await createDigestDeliveryAdapter(f)({channel:'email',digestId:'9',recipientRef:'2'},{lease});
  assert.equal(result.outcome,allowed?'delivered':'permanent_failure');
  assert.equal(f.sent.length,allowed?1:0);
  if(allowed)assert.match(f.sent[0].text,/Resumo diário/);
 }
});
test('shared worker passes digest identity without pretending it is an event',async()=>{
 let actual;
 const w=createNotificationWorker({enabled:true,channel:'email',repository:{
  claimNext:async()=>({id:'9',digestId:'9',channel:'email',recipientRef:'2',leaseToken:lease.token}),
  acknowledge:async()=>true,reject:async()=>assert.fail('unexpected rejection')},
  deliver:async p=>{actual=p;return {outcome:'delivered'};}});
 assert.equal((await w.runOnce()).status,'delivered');
 assert.deepEqual(actual,{digestId:'9',channel:'email',recipientRef:'2'});
});
