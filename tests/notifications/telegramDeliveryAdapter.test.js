'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {createRecipientVault}=require('../../src/modules/notifications/recipientVault');
const {createTelegramDeliveryAdapter}=require('../../src/modules/notifications/telegram/telegramDeliveryAdapter');
const {createNotificationWorker}=require('../../src/modules/notifications/notificationDeliveryWorker');
const payload={eventId:'41',eventAction:'opened',channel:'telegram',recipientRef:'9'};
const lease={id:'4',token:'00000000-0000-4000-8000-000000000001'};
function fixture({available=true,error=null,group=false,corrupt=false}={}){
 const vault=createRecipientVault({encryptionKey:randomBytes(32),lookupKey:randomBytes(32)});
 const sealed=vault.seal({userId:'8',channel:'telegram',destination:group?'-12345':'12345'});
 const calls=[],sent=[];
 const row={user_id:'8',destination_ciphertext:sealed.destinationCiphertext,
  destination_nonce:sealed.destinationNonce,destination_tag:corrupt?Buffer.alloc(16):sealed.destinationTag,
  event_id:'41',equipment_id:'5',interface_id:null,event_type:'equipment_unreachable',
  severity:'critical',occurred_at:new Date('2026-12-22T20:00:00Z'),message:'secret'};
 const deliver=createTelegramDeliveryAdapter({vault,db:{async query(sql,args){
  calls.push({sql,args});return {rows:available?[row]:[]};
 }},telegram:{async sendMessage(data){sent.push(data);if(error)throw error;}}});
 return {deliver,calls,sent};
}
test('Delivery reads authorized live lease and sends only formatted message',async()=>{
 const f=fixture();
 assert.deepEqual(await f.deliver(payload,{lease}),{outcome:'delivered'});
 assert.deepEqual(f.calls[0].args,['4',lease.token,'41','opened','9']);
 for(const clause of ["r.status='verified'","r.enabled=TRUE","u.is_active=TRUE",
  "o.status='leased'","o.lease_until>statement_timestamp()","o.expires_at>statement_timestamp()"])
  assert.ok(f.calls[0].sql.includes(clause));
 assert.equal(f.sent[0].chatId,'12345');
 assert.match(f.sent[0].text,/Equipamento: #5/);
 assert.ok(!JSON.stringify(f.sent).includes(lease.token));
 assert.doesNotMatch(f.sent[0].text,/secret/);
});
test('Missing or revoked recipient or stale lease prevents send',async()=>{
 const f=fixture({available:false});
 assert.equal((await f.deliver(payload,{lease})).outcome,'permanent_failure');
 assert.equal(f.sent.length,0);
});
test('Group and corrupt vault records fail closed',async()=>{
 for(const options of [{group:true},{corrupt:true}]){
  const f=fixture(options);
  assert.equal((await f.deliver(payload,{lease})).outcome,'permanent_failure');
  assert.equal(f.sent.length,0);
 }
});
test('Cross-channel or malformed lease fails before query',async()=>{
 const f=fixture();
 await assert.rejects(f.deliver({...payload,channel:'email'},{lease}),/Invalid delivery channel/);
 await assert.rejects(f.deliver(payload,{lease:{...lease,token:'bad'}}),/Invalid delivery lease/);
 assert.equal(f.calls.length,0);
});
test('Aborted delivery never sends',async()=>{
 const f=fixture();
 assert.equal((await f.deliver(payload,{lease,signal:AbortSignal.abort()})).outcome,'temporary_failure');
 assert.equal(f.calls.length,0);
});
test('Provider errors are classified without exposing response text',async()=>{
 for(const [code,outcome] of [['FORBIDDEN','permanent_failure'],
  ['BAD_REQUEST','permanent_failure'],['INVALID_CREDENTIALS','temporary_failure'],
  ['UNKNOWN_OUTCOME','unknown']]){
  const f=fixture({error:Object.assign(Error('secret'),{code})});
  assert.deepEqual(await f.deliver(payload,{lease}),{outcome});
 }
});
test('Worker passes live lease internally and persists Telegram rate limit',async()=>{
 const f=fixture({error:{code:'RATE_LIMITED',retryAfter:180}});
 let rejected;
 const worker=createNotificationWorker({enabled:true,channel:'telegram',deliver:f.deliver,
  repository:{claimNext:async()=>({...payload,id:lease.id,leaseToken:lease.token}),
   acknowledge:async()=>{throw Error('Unexpected ACK');},
   reject:async args=>{rejected=args;return {status:'queued'};}}});
 assert.deepEqual(await worker.runOnce(),{status:'queued'});
 assert.deepEqual(rejected,{id:lease.id,token:lease.token,errorCode:'RATE_LIMITED',retryAfterSeconds:180});
});
test('Successful adapter ACKs only the claimed lease',async()=>{
 const f=fixture();let ack;
 const worker=createNotificationWorker({enabled:true,channel:'telegram',deliver:f.deliver,
  repository:{claimNext:async()=>({...payload,id:lease.id,leaseToken:lease.token}),
   acknowledge:async args=>{ack=args;return true;},
   reject:async()=>{throw Error('Unexpected reject');}}});
 assert.deepEqual(await worker.runOnce(),{status:'delivered'});
 assert.deepEqual(ack,lease);
});
