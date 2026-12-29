'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createSimulatedProviders}=require('./helpers/simulatedProviders');
const email={to:'fixture@example.org',subject:'Fixture',text:'Fixture',html:'<p>Fixture</p>'};
const telegram={chatId:'123',text:'Fixture'};
test('real clients decode simulated successful deliveries without network',async()=>{
 const accepted=[],s=createSimulatedProviders({onAccepted:x=>accepted.push(x)});
 assert.equal((await s.telegramFactory().getMe()).id,'12345');
 assert.equal((await s.telegramFactory().sendMessage(telegram)).messageId,1);
 assert.equal((await s.brevoFactory().sendMessage(email)).status,'accepted');
 assert.deepEqual(accepted,[{channel:'telegram',sequence:1},{channel:'email',sequence:2}]);
});
test('both clients decode provider throttling',async()=>{
 const s=createSimulatedProviders({telegramOutcomes:['rate_limited'],emailOutcomes:['rate_limited']});
 for(const [client,payload] of [[s.telegramFactory(),telegram],[s.brevoFactory(),email]])
  await assert.rejects(client.sendMessage(payload),e=>e.code==='RATE_LIMITED'&&e.retryAfter===2);
});
test('accepted but lost response is distinguishable in fixture only',async()=>{
 const accepted=[],s=createSimulatedProviders({emailOutcomes:['accepted_then_lost'],onAccepted:x=>accepted.push(x)});
 await assert.rejects(s.brevoFactory().sendMessage(email),e=>e.code==='UNKNOWN_OUTCOME');
 assert.equal(accepted.length,1);
});
test('poll replay honors offset and survives new client',async()=>{
 const s=createSimulatedProviders({updates:[{update_id:10},{update_id:11}]});
 assert.equal((await s.telegramFactory().getUpdates()).length,2);
 assert.deepEqual(await s.telegramFactory().getUpdates({offset:11}),[{update_id:11}]);
 assert.deepEqual(await s.telegramFactory().getUpdates({offset:12}),[]);
});
test('malformed response never becomes successful acceptance',async()=>{
 const s=createSimulatedProviders({emailOutcomes:['invalid_response'],telegramOutcomes:['invalid_response']});
 await assert.rejects(s.brevoFactory().sendMessage(email),e=>e.code==='UNKNOWN_OUTCOME');
 await assert.rejects(s.telegramFactory().sendMessage(telegram),e=>e.code==='UNKNOWN_OUTCOME');
});
