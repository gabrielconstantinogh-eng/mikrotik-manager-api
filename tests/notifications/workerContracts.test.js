'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createWorkerContracts}=require('../../src/modules/notifications/runtime/workerContracts');
const {createEquipmentScope}=require('../../src/modules/notifications/runtime/equipmentScope');
test('channel scope selects only fixed wrapper',async()=>{
 for(const mode of ['telegram','email']){
  const scope=createEquipmentScope(mode);
  assert.equal(await scope.authorizeEquipment({query:async(sql,args)=>{assert.match(sql,new RegExp('mkm_notify_'+mode+'_authorized'));assert.deepEqual(args,['1','2']);return {rows:[{allowed:true}]};}},{recipientId:'1',equipmentId:'2'}),true);
 }
});
test('digest lock cannot choose telegram or blocking mode',async()=>{
 const c=createWorkerContracts('digest'),db={query:async()=>assert.fail()};
 await assert.rejects(c.lockRecipient(db,{recipientId:'1',channel:'telegram',skipLocked:true}));
 await assert.rejects(c.lockRecipient(db,{recipientId:'1'}));
});
test('poll confirmation passes only digest and cannot publish',async()=>{
 const c=createWorkerContracts('telegram-poll');
 const result=await c.confirmTelegram({query:async(sql,args)=>{assert.match(sql,/poll_confirm/);assert.deepEqual(args,['1','ab'.repeat(32)]);return {rows:[{verified:true}]};}},{recipientId:'1',digest:Buffer.alloc(32,0xab)});
 assert.deepEqual(result,{status:'verified',recipientId:'1'});
 await assert.rejects(c.insertIntent({},{}));
});
