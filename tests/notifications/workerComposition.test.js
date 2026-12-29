'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {composeWorker}=require('../../src/modules/notifications/runtime/workerComposition');
test('all six modes disabled without database or credentials',async()=>{
 for(const mode of ['telegram','telegram-poll','email','digest','maintenance','publisher']){
  const w=composeWorker({mode});assert.equal((await w.run({signal:new AbortController().signal})).status,'disabled');
 }
});
test('maintenance runs both sweeps and bounded retention without credentials',async()=>{
 const calls=[],controller=new AbortController();
 const w=composeWorker({mode:'maintenance',enabled:'1',pool:{connect(){},async query(sql){calls.push(sql);return {rowCount:0,rows:[{affected:0}]};}},
 wait:async()=>controller.abort()});
 await w.run({signal:controller.signal});assert.equal(calls.length,12);
 assert.match(calls[0],/notification_outbox/);assert.match(calls[1],/notification_digest_runs/);
});
test('telegram identity mismatch stops before claiming jobs',async()=>{
 const w=composeWorker({mode:'telegram',enabled:'1',pool:{connect(){},query(){assert.fail('no claim');}},
 credentials:{vault:{open(){}},token:'fixture',botId:'1'},scope:{authorizeEquipment:async()=>true},
 telegramFactory:()=>({getMe:async()=>({id:'2'}),sendMessage(){assert.fail();}})});
 assert.equal((await w.run({signal:new AbortController().signal})).status,'identity_mismatch');
});
test('enabled publisher and delivery modes require explicit scope',()=>{
 const pool={connect(){},query(){}};
 assert.throws(()=>composeWorker({mode:'publisher',enabled:'1',pool}),/scope/);
 assert.throws(()=>composeWorker({mode:'email',enabled:'1',pool,credentials:{vault:{},apiKey:'fixture',senderEmail:'a@example.org'}}),/authorization/);
});

test('missing delivery scope prevents even provider factory construction',()=>{
 const pool={connect(){},query(){}};
 for(const mode of ['telegram','email','digest']){
  let constructed=0;
  const factory=()=>{constructed++;throw Error('Unexpected provider construction');};
  assert.throws(()=>composeWorker({mode,enabled:'1',pool,credentials:{vault:{},token:'fixture',botId:'1',apiKey:'fixture',senderEmail:'a@example.org'},telegramFactory:factory,brevoFactory:factory}),mode==='digest'?/Digest scope/:/Equipment authorization/);
  assert.equal(constructed,0);
 }
});
