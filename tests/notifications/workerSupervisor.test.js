'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createWorkerSupervisor}=require('../../src/modules/notifications/runtime/workerSupervisor');
test('disabled supervisor never calls task',async()=>{
 const w=createWorkerSupervisor({name:'email',runOnce:async()=>assert.fail()});
 assert.deepEqual(await w.run({signal:new AbortController().signal}),{status:'disabled'});
});
test('cycles serially and stops without starting another cycle',async()=>{
 const c=new AbortController(),delays=[],statuses=[];let calls=0;
 const w=createWorkerSupervisor({name:'email',enabled:true,report:r=>statuses.push(r.status),
 runOnce:async()=>({status:++calls===1?'delivered':'idle'}),
 wait:async ms=>{delays.push(ms);if(delays.length===2)c.abort();}});
 assert.equal((await w.run({signal:c.signal})).status,'stopped');
 assert.equal(calls,2);assert.deepEqual(delays,[250,2000]);
 assert.deepEqual(statuses,['started','delivered','idle','stopped']);
});
test('sanitized backoff on errors resets after success',async()=>{
 const c=new AbortController(),delays=[],reports=[];let calls=0;
 const w=createWorkerSupervisor({name:'digest',enabled:true,report:r=>reports.push(r),
 runOnce:async()=>{if(++calls!==3)throw Error('SECRET');return {status:'idle'};},
 wait:async ms=>{delays.push(ms);if(delays.length===4)c.abort();}});
 await w.run({signal:c.signal});assert.deepEqual(delays,[1000,2000,2000,1000]);
 assert.ok(!JSON.stringify(reports).includes('SECRET'));
});
test('provider backoff is not shortened by local backoff limit',async()=>{
 const c=new AbortController();let delay;
 const w=createWorkerSupervisor({name:'poll',enabled:true,runOnce:async()=>({status:'backoff',retryAfterSeconds:120}),
 wait:async ms=>{delay=ms;c.abort();}});
 await w.run({signal:c.signal});assert.equal(delay,120000);
});
test('identity mismatch stops without retry',async()=>{
 const w=createWorkerSupervisor({name:'poll',enabled:true,runOnce:async()=>({status:'identity_mismatch'}),wait:async()=>assert.fail()});
 assert.equal((await w.run({signal:new AbortController().signal})).status,'identity_mismatch');
});
test('concurrent run refused',async()=>{
 const c=new AbortController();let release;
 const w=createWorkerSupervisor({name:'email',enabled:true,runOnce:()=>new Promise(r=>{release=r;})});
 const first=w.run({signal:c.signal});
 await assert.rejects(w.run({signal:c.signal}),/already running/);
 c.abort();release({status:'idle'});await first;
});
