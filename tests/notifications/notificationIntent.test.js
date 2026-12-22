'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {makeNotificationDeliveryKey,buildNotificationIntent}=
 require('../../src/modules/notifications/notificationIntent');

const input={eventId:'41',eventAction:'opened',channel:'telegram',recipientRef:'9'};
test('same event/action/channel/recipient always produces the same SHA-256 key',()=>{
 const a=makeNotificationDeliveryKey(input),b=makeNotificationDeliveryKey({...input});
 assert.match(a,/^[a-f0-9]{64}$/);assert.equal(a,b);
 assert.deepEqual(buildNotificationIntent(input),{...input,idempotencyKey:a});
});
test('different event, action, channel or recipient cannot coalesce',()=>{
 const baseline=makeNotificationDeliveryKey(input);
 for(const field of ['eventId','eventAction','channel','recipientRef']){
  const value={eventId:'42',eventAction:'resolved',channel:'email',recipientRef:'10'}[field];
  const other=makeNotificationDeliveryKey({...input,[field]:value});
  assert.notEqual(other,baseline,field);
 }
});
test('boundary IDs accepted, and prototype keys never influence payload',()=>{
 const id='9223372036854775807';
 assert.match(makeNotificationDeliveryKey({...input,eventId:id,recipientRef:id}),/^[0-9a-f]{64}$/);
 assert.throws(()=>makeNotificationDeliveryKey({__proto__:{},...input,eventAction:'__proto__'}),/Invalid eventAction/);
});
test('rejects noncanonical, overflowing and caller-controlled IDs',()=>{
 for(const id of [undefined,null,0,1,'','0','01','-1',' 1','1.0',
  '9223372036854775808','99999999999999999999','01; DELETE','1@example.org']){
  for(const field of ['eventId','recipientRef']){
   assert.throws(()=>makeNotificationDeliveryKey({...input,[field]:id}),/Invalid/);
  }
 }
});
test('channel and action are closed enums',()=>{
 for(const channel of [null,undefined,'webhook','TELEGRAM','http','telegram\n']){
  assert.throws(()=>makeNotificationDeliveryKey({...input,channel}),/Invalid channel/);
 }
 for(const eventAction of [null,undefined,'send','acknowledged','__proto__']){
  assert.throws(()=>makeNotificationDeliveryKey({...input,eventAction}),/Invalid eventAction/);
 }
});
test('builder never includes an arbitrary notification body or destination address',()=>{
 const intent=buildNotificationIntent({...input,body:'SECRET',destination:'someone@example.org'});
 assert.deepEqual(Object.keys(intent).sort(),['channel','eventAction','eventId','idempotencyKey','recipientRef'].sort());
 assert.equal(Object.isFrozen(intent),true);
 assert.equal(JSON.stringify(intent).includes('SECRET'),false);
});
