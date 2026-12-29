'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createWorkerReporter}=require('../../src/modules/notifications/runtime/workerObservability');
test('aggregates routine cycles, reports state and drops sensitive fields',()=>{
 let time=0;const logs=[];const r=createWorkerReporter({mode:'maintenance',now:()=>time,write:s=>logs.push(JSON.parse(s))});
 r.report({worker:'maintenance',status:'started'});
 for(let i=0;i<30;i++)r.report({worker:'maintenance',status:'completed',metrics:{buckets:2,secret:'SECRET',recipientId:'123'}});
 assert.equal(logs.length,1);
 time=60000;r.report({worker:'maintenance',status:'idle'});
 assert.equal(logs.length,2);assert.equal(logs[1].counts.completed,30);assert.equal(logs[1].totals.buckets,60);
 assert.ok(!JSON.stringify(logs).includes('SECRET'));assert.ok(!JSON.stringify(logs).includes('recipientId'));
});
test('repeated backoff is summarized and shutdown flushes',()=>{
 const logs=[];const r=createWorkerReporter({mode:'email',write:s=>logs.push(JSON.parse(s))});
 for(let i=0;i<5;i++)r.report({worker:'email',status:'backoff'});
 r.report({worker:'email',status:'stopped'});
 assert.equal(logs.length,3);assert.equal(logs[2].counts.backoff,5);
});
test('rejects unknown state or worker',()=>{
 const r=createWorkerReporter({mode:'email',write:()=>assert.fail()});
 assert.throws(()=>r.report({worker:'email',status:'SECRET'}));
 assert.throws(()=>r.report({worker:'digest',status:'idle'}));
});
