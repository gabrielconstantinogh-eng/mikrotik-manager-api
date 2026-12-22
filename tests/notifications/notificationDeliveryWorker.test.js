'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createNotificationWorker}=
 require('../../src/modules/notifications/notificationDeliveryWorker');
const claim={id:'4',eventId:'41',eventAction:'opened',channel:'telegram',
 recipientRef:'9',attemptCount:1,leaseToken:'secret-lease-token'};
function repo(claimed=claim){
 const calls=[];
 return {
  calls,
  claimNext:async(opts)=>{calls.push(['claim',opts]);return claimed;},
  acknowledge:async(data)=>{calls.push(['ack',data]);return true;},
  reject:async(data)=>{calls.push(['reject',data]);return {status:'queued'};}
 };
}
test('disabled worker never claims jobs or invokes delivery',async()=>{
 assert.deepEqual(await createNotificationWorker({enabled:false}).runOnce(),{status:'disabled'});
});
test('enabled worker requires known channel and injected dependencies',()=>{
 assert.throws(()=>createNotificationWorker({enabled:true,channel:'webhook'}),/Invalid worker channel/);
 assert.throws(()=>createNotificationWorker({enabled:true,channel:'telegram'}),/Worker dependencies/);
});
test('idle queue does not dispatch',async()=>{
 const r=repo(null);let calls=0;
 const x=await createNotificationWorker({
  enabled:true,channel:'telegram',repository:r,deliver:async()=>{calls++;}
 }).runOnce();
 assert.deepEqual(x,{status:'idle'});assert.equal(calls,0);
 assert.deepEqual(r.calls,[['claim',{channel:'telegram'}]]);
});
test('successful provider result ACKs current lease only',async()=>{
 const r=repo();let sent;
 const x=await createNotificationWorker({
  enabled:true,channel:'telegram',repository:r,deliver:async(payload,{signal})=>{
   sent=payload;assert.equal(signal.aborted,false);return {outcome:'delivered'};
  }
 }).runOnce();
 assert.deepEqual(x,{status:'delivered'});
 assert.deepEqual(sent,{eventId:'41',eventAction:'opened',channel:'telegram',recipientRef:'9'});
 assert.equal(Object.isFrozen(sent),true);
 assert.deepEqual(r.calls.at(-1),['ack',{id:'4',token:'secret-lease-token'}]);
 assert.equal(JSON.stringify(sent).includes('secret-lease-token'),false);
});
test('stolen lease cannot be acknowledged as success',async()=>{
 const r=repo();r.acknowledge=async()=>false;
 const x=await createNotificationWorker({
  enabled:true,channel:'telegram',repository:r,
  deliver:async()=>({outcome:'delivered'})
 }).runOnce();
 assert.equal(x.status,'lease_lost');
});
for(const [outcome,code] of [
 ['temporary_failure','CHANNEL_UNAVAILABLE'],
 ['rate_limited','RATE_LIMITED'],
 ['permanent_failure','PROVIDER_REJECTED'],
 ['unrecognized','UNKNOWN_OUTCOME']
]){
 test('outcome '+outcome+' schedules correct failure class',async()=>{
  const r=repo();
  const x=await createNotificationWorker({
   enabled:true,channel:'telegram',repository:r,
   deliver:async()=>({outcome})
  }).runOnce();
  assert.equal(x.status,'queued');
  assert.deepEqual(r.calls.at(-1),['reject',{
   id:'4',token:'secret-lease-token',errorCode:code
  }]);
 });
}
test('uncertain provider exception never leaks message into DB',async()=>{
 const r=repo();
 const x=await createNotificationWorker({
  enabled:true,channel:'telegram',repository:r,
  deliver:async()=>{throw Error('confidential third-party response');}
 }).runOnce();
 assert.equal(x.status,'queued');
 assert.equal(r.calls.at(-1)[1].errorCode,'UNKNOWN_OUTCOME');
 assert.equal(JSON.stringify(r.calls).includes('confidential'),false);
});
test('cross-channel claim fails closed before dispatch',async()=>{
 const r=repo({...claim,channel:'email'});let sent=false;
 await assert.rejects(createNotificationWorker({
  enabled:true,channel:'telegram',repository:r,deliver:async()=>{sent=true;}
 }).runOnce(),/Cross-channel/);
 assert.equal(sent,false);
});
