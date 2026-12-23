'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {
 insertIntent,claimNext,acknowledge,reject,sweep,LEASE_SECONDS
}=require('../../src/modules/notifications/notificationOutboxRepository');
const token='00000000-0000-4000-8000-000000000001';
const lease={id:'4',event_id:'41',event_action:'opened',channel:'telegram',
 recipient_ref:'9',attempt_count:1,lease_token:token,
 lease_until:new Date('2026-12-22T20:00:00Z'),expires_at:new Date('2026-12-23T20:00:00Z')};
const db=(fn)=>({query:fn});
test('claim uses one atomic skip-locked statement scoped to the selected channel',async()=>{
 const calls=[];
 const got=await claimNext(db(async(sql,params)=>{
  calls.push({sql,params});
  return {rows:[lease]};
 }),{channel:'telegram'});
 assert.equal(calls.length,1);
 assert.match(calls[0].sql,/FOR UPDATE OF o SKIP LOCKED/);
 assert.match(calls[0].sql,/r.status='verified'/);
 assert.match(calls[0].sql,/u.is_active=TRUE/);
 assert.match(calls[0].sql,/attempt_count<12/);
 assert.match(calls[0].sql,/status='leased'/);
 assert.equal(calls[0].params[1],LEASE_SECONDS);
 assert.equal(calls[0].params[2],'telegram');
 assert.match(calls[0].params[0],/^[a-f0-9-]{36}$/);
 assert.equal(got.id,'4');
 assert.equal(got.leaseToken,token);
 assert.equal(got.eventId,'41');
 assert.equal(Object.isFrozen(got),true);
});
test('claim rejects missing or unapproved channels before database access',async()=>{
 const failing=db(async()=>{throw Error('db accessed');});
 for(const channel of [undefined,'webhook','Telegram',null]){
  await assert.rejects(claimNext(failing,{channel}),/Invalid worker channel/);
 }
});
test('claim returns null when queue is empty',async()=>{
 assert.equal(await claimNext(db(async()=>({rows:[]})),{channel:'email'}),null);
});
test('ACK requires current lease, unique token and expiration not passed',async()=>{
 const calls=[];
 const yes=await acknowledge(db(async(sql,args)=>{
  calls.push({sql,args});return {rowCount:1,rows:[{id:'4'}]};
 }),{id:'4',token});
 assert.equal(yes,true);
 assert.match(calls[0].sql,/lease_until>statement_timestamp\(\)/);
 assert.match(calls[0].sql,/lease_token=\$2::uuid/);
 assert.match(calls[0].sql,/status='delivered'/);
 assert.deepEqual(calls[0].args,['4',token]);
 const stale=await acknowledge(db(async()=>({rowCount:0})),{id:'4',token});
 assert.equal(stale,false);
});
test('reject has finite backoff, terminal states and no exception messages',async()=>{
 for(const [code,permanent] of [
  ['RATE_LIMITED',false],['UNKNOWN_OUTCOME',false],
  ['PROVIDER_REJECTED',true],['TRANSPORT_TIMEOUT',false]
 ]){
  const calls=[];
  const res=await reject(db(async(sql,args)=>{
   calls.push({sql,args});return {rows:[{id:'4',status:'queued'}]};
  }),{id:'4',token,errorCode:code});
  assert.equal(res.id,'4');
  assert.equal(calls[0].args[2],permanent);
  assert.equal(calls[0].args[3],code);
  assert.match(calls[0].sql,/make_interval\(secs =>/);
  assert.match(calls[0].sql,/attempt_count>=12/);
 }
});
test('reject prohibits arbitrary error text before SQL',async()=>{
 const fail=db(async()=>{throw Error('db accessed');});
 for(const code of ['oops','HTTP 500 /secret','DECRYPTION_KEY',null,undefined]){
  await assert.rejects(reject(fail,{id:'4',token,errorCode:code}),/Invalid delivery error/);
 }
});
test('invalid IDs and malformed/stale tokens cannot ACK or reject',async()=>{
 const fail=db(async()=>{throw Error('db accessed');});
 for(const id of ['01','9223372036854775808','4;DROP',5]){
  await assert.rejects(acknowledge(fail,{id,token}),/Invalid delivery id/);
 }
 await assert.rejects(acknowledge(fail,{id:'4',token:'bad'}),/Invalid lease token/);
});
test('sweep is bounded and never deletes queue history',async()=>{
 const calls=[];
 const count=await sweep(db(async(sql,args)=>{
  calls.push(sql);assert.equal(args,undefined);return {rowCount:2};
 }));
 assert.equal(count,2);
 assert.match(calls[0],/LIMIT 100 FOR UPDATE SKIP LOCKED/);
 assert.doesNotMatch(calls[0],/DELETE FROM/);
});
test('enqueue requires real matching event transition and no duplicate write',async()=>{
 const calls=[];
 const id=await insertIntent(db(async(sql,args)=>{
  calls.push({sql,args});return {rows:[{id:'900'}]};
 }),{eventId:'41',eventAction:'opened',channel:'telegram',recipientRef:'9',
   expiresAt:'2026-12-23T19:00:00.000Z'});
 assert.equal(id,'900');
 assert.match(calls[0].sql,/FROM public.monitoring_events e/);
 assert.match(calls[0].sql,/ON CONFLICT DO NOTHING/);
 assert.equal(calls[0].args.length,6);
 assert.equal(calls[0].args[0],'41');
 assert.match(calls[0].args[4],/^[a-f0-9]{64}$/);
});
test('enqueue returns null when unique identity already exists or event is not eligible',async()=>{
 const id=await insertIntent(db(async()=>({rows:[]})),{
  eventId:'41',eventAction:'opened',channel:'email',recipientRef:'9',
  expiresAt:'2026-12-23T19:00:00Z'
 });
 assert.equal(id,null);
});
test('enqueue refuses invalid expiry and IDs without connecting',async()=>{
 const fail=db(async()=>{throw Error('db accessed');});
 await assert.rejects(insertIntent(fail,{eventId:'1',eventAction:'opened',
  channel:'email',recipientRef:'2',expiresAt:'yesterday'}),/Invalid expiration/);
 await assert.rejects(insertIntent(fail,{eventId:'01',eventAction:'opened',
  channel:'email',recipientRef:'2',expiresAt:'2027-01-01T00:00:00Z'}),/Invalid eventId/);
});

test('reject persists retry_after as a minimum backoff until job expiry',async()=>{
 const calls=[];
 await reject(db(async(sql,args)=>{calls.push({sql,args});return {rows:[]};}),
  {id:'4',token,errorCode:'RATE_LIMITED',retryAfterSeconds:180});
 assert.equal(calls[0].args[4],180);
 assert.match(calls[0].sql,/GREATEST\(\$5::double precision/);
 assert.match(calls[0].sql,/expires_at-statement_timestamp/);
});
test('reject validates provider delay before SQL',async()=>{
 const fail=db(async()=>{throw Error('db accessed');});
 for(const retryAfterSeconds of [-1,1.5,Infinity,'30']){
  await assert.rejects(reject(fail,{id:'4',token,errorCode:'RATE_LIMITED',retryAfterSeconds}),/Invalid retry delay/);
 }
 await assert.rejects(reject(fail,{id:'4',token,errorCode:'UNKNOWN_OUTCOME',retryAfterSeconds:30}),/Invalid retry delay/);
});
