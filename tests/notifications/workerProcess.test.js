'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {runWorkerProcess}=require('../../src/modules/notifications/runtime/workerProcess');
const {ROLES}=require('../../src/modules/notifications/runtime/runtimePlan');
test('disabled modes never load credentials or connect',async()=>{
 for(const mode of Object.keys(ROLES))assert.deepEqual(await runWorkerProcess({mode,createPool:()=>assert.fail()}),{status:'disabled',exitCode:0});
});
test('enabled modes still blocked even under expected nonroot identity',async()=>{
 for(const [mode,username] of Object.entries(ROLES))assert.deepEqual(await runWorkerProcess({mode,enabled:'1',identity:{uid:1000,username},createPool:()=>assert.fail()}),{status:'deployment_blocked',exitCode:78});
});
test('root or wrong OS identity refused before pool creation',async()=>{
 for(const identity of [{uid:0,username:'mkm_notify_email'},{uid:1000,username:'other'}]){
  assert.equal((await runWorkerProcess({mode:'email',enabled:'1',identity,createPool:()=>assert.fail()})).status,'identity_mismatch');
 }
});
