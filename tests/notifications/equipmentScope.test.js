'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createEquipmentScope}=require('../../src/modules/notifications/runtime/equipmentScope');
test('authorization requires literal true from trusted SQL',async()=>{
 const s=createEquipmentScope();
 for(const allowed of [false,null,'true',true]){
  assert.equal(await s.authorizeEquipment({query:async()=>({rows:[{allowed}]})},{recipientId:'1',equipmentId:'2'}),allowed===true);
 }
});
test('recipient list uses capture timestamp and bounded query',async()=>{
 const s=createEquipmentScope(),at=new Date();
 const db={query:async(sql,args)=>{assert.match(sql,/mkm_notify_scope_recipients/);assert.deepEqual(args,['2',at,101]);return {rows:[{id:'3',channel:'email'}]};}};
 assert.deepEqual(await s.listRecipients(db,{equipmentId:'2',capturedAt:at,limit:101}),[{id:'3',channel:'email'}]);
 await assert.rejects(s.listRecipients(db,{equipmentId:'2',capturedAt:at,limit:102}));
});
test('digest scope never invents history coverage',async()=>{
 const s=createEquipmentScope();
 assert.deepEqual(await s.resolveScope({query:async()=>({rows:[{equipment_id:'2'}]})},{recipientId:'1'}),{equipmentIds:['2'],historyComplete:false});
});
