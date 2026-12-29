'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createEquipmentScope}=require('../../src/modules/notifications/runtime/equipmentScope');
const {formatDigest}=require('../../src/modules/notifications/digest/digestFormatter');
test('recorded scope never claims continuous history',async()=>{
 const scope=createEquipmentScope('digest');
 const result=await scope.resolveScope({query:async(sql)=>{assert.match(sql,/mkm_notify_digest_recorded_scope/);return {rows:[{equipment_id:'1'}]};}},{recipientId:'2',from:'2026-12-01T00:00:00Z',to:'2026-12-02T00:00:00Z'});
 assert.deepEqual(result,{equipmentIds:['1'],historyComplete:false,recordedHistoryComplete:true});
});
test('empty recorded scope fails closed',async()=>{
 const result=await createEquipmentScope('digest').resolveScope({query:async()=>({rows:[]})},{recipientId:'2',from:'2026-12-01T00:00:00Z',to:'2026-12-02T00:00:00Z'});
 assert.equal(result.recordedHistoryComplete,false);
});
test('recorded report labels limited coverage',()=>{
 const result=formatDigest({from:'2026-12-01T00:00:00Z',to:'2026-12-02T00:00:00Z',coverage:'recorded_events_only',groups:[],affectedEquipmentCount:0,opened:0,resolved:0,ongoing:0,transitions:0});
 assert.match(result.text,/não comprova monitoramento contínuo/);
});
