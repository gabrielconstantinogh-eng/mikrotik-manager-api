'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {diagnoseAvailabilityResult}=require('../../../src/modules/monitoring/engine/availabilityDiagnosticAdapter');
const nowMs=Date.parse('2026-12-22T19:10:40.826Z');
const observedAt=new Date(nowMs).toISOString();
const assess=(result,extra={})=>diagnoseAvailabilityResult(result,{observedAt,nowMs,...extra});

test('successful legacy availability response maps to REST only',()=>{
 const x=assess({error:null});
 assert.equal(x.rest,'reachable');assert.equal(x.tunnel,'unknown');assert.equal(x.wan,'unknown');
 assert.equal(x.wanFailureInferredFromRest,false);
});
test('legacy CONNECTION_ERROR becomes unknown WAN and unknown tunnel',()=>{
 const x=assess({error:{code:'CONNECTION_ERROR',message:'Sensitive details never copied'}});
 assert.equal(x.rest,'unreachable');assert.equal(x.reason,'rest_unreachable_cause_unknown');
 assert.equal(x.tunnel,'unknown');assert.equal(x.wan,'unknown');
 assert.equal(JSON.stringify(x).includes('Sensitive'),false);
});
test('local monitor transport unavailable is not labeled as equipment internet loss',()=>{
 const x=assess({error:{code:'MONITOR_TRANSPORT_UNAVAILABLE'}});
 assert.equal(x.rest,'transport_error');assert.equal(x.wan,'unknown');
});
test('unauthorized or TLS result stays distinct from path issues',()=>{
 const a=assess({error:{code:'AUTH_ERROR'}});
 const b=assess({error:{code:'ERR_TLS_CERT_ALTNAME_INVALID'}});
 assert.equal(a.reason,'rest_authentication_failure');assert.equal(b.reason,'rest_tls_failure');
});
test('collector skipped, malformed output and missing error code remain unknown',()=>{
 for(const input of [null,undefined,{},{error:{}},{error:'bad'},[]]){
  assert.equal(assess(input).rest,'unknown');
 }
});
test('stale response is ignored even if it claims success',()=>{
 const x=assess({error:null},{nowMs:nowMs+61000});
 assert.equal(x.rest,'unknown');
});
test('diagnostic is side-effect free and does not mutate caller input',()=>{
 const data={error:{code:'CONNECTION_ERROR'}};
 const original=JSON.stringify(data);
 const result=assess(data);
 assert.equal(JSON.stringify(data),original);
 assert.equal(Object.isFrozen(result),true);
});
