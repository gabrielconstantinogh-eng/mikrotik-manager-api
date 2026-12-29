'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createNotificationMaintenance,STAGES}=require('../../src/modules/notifications/runtime/notificationMaintenance');
test('disabled maintenance never accesses database',async()=>{
 const w=createNotificationMaintenance({pool:{query(){assert.fail();}}});
 assert.deepEqual(await w.runOnce(),{status:'disabled'});
});
test('one bounded statement per stage and counters only',async()=>{
 const calls=[];
 const w=createNotificationMaintenance({enabled:true,pool:{async query(sql,args){calls.push({sql,args});return {rowCount:2,rows:[{affected:3}]};}}});
 const result=await w.runOnce();
 assert.equal(result.status,'completed');assert.equal(result.summary.outboxReconciled,2);
 assert.deepEqual(calls.slice(2).map(c=>c.args[0]),STAGES);
 assert.equal(result.summary.ledger,3);
});
test('abort between stages stops subsequent database calls',async()=>{
 const c=new AbortController();let calls=0;
 const w=createNotificationMaintenance({enabled:true,pool:{async query(){if(++calls===3)c.abort();return {rowCount:0,rows:[{affected:0}]};}}});
 assert.equal((await w.runOnce({signal:c.signal})).status,'stopped');assert.equal(calls,3);
});
test('invalid affected count fails closed',async()=>{
 const w=createNotificationMaintenance({enabled:true,pool:{async query(){return {rowCount:0,rows:[{affected:101}]};}}});
 await assert.rejects(w.runOnce(),/Invalid maintenance result/);
});
