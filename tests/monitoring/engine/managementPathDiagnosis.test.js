'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {diagnoseManagementPath}=require('../../../src/modules/monitoring/engine/managementPathDiagnosis');
const NOW=Date.parse('2026-12-22T19:10:40.826Z');
const at=new Date(NOW).toISOString();
const validRest={observedAt:at,outcome:'success'};
const disconnected={observedAt:at,outcome:'error',errorCode:'CONNECTION_ERROR'};
const tunnel=outcome=>({observedAt:at,method:'independent_authenticated_tunnel_probe',outcome});
const run=extra=>diagnoseManagementPath({nowMs:NOW,...extra});
const expectedUnknown={rest:'unknown',tunnel:'unknown',wan:'unknown',reason:'insufficient_evidence',wanFailureInferredFromRest:false};

test('no evidence gives unknown in all three independent domains',()=>{
 assert.deepEqual(run(),expectedUnknown);
});
test('real-world CONNECTION_ERROR does not imply WireGuard or WAN outage',()=>{
 assert.deepEqual(run({restObservation:disconnected}),{
  rest:'unreachable',tunnel:'unknown',wan:'unknown',
  reason:'rest_unreachable_cause_unknown',wanFailureInferredFromRest:false
 });
});
test('a successful REST probe does not make WAN verified',()=>{
 assert.deepEqual(run({restObservation:validRest}),{
  rest:'reachable',tunnel:'unknown',wan:'unknown',
  reason:'rest_reachable_now',wanFailureInferredFromRest:false
 });
});
for(const [code,reason,state] of [
 ['AUTH_ERROR','rest_authentication_failure','auth_error'],
 ['CERT_HAS_EXPIRED','rest_tls_failure','tls_error'],
 ['ERR_TLS_MKM_CERTIFICATE_POLICY','rest_tls_failure','tls_error'],
 ['HTTP_ERROR','rest_api_failure','api_error'],
 ['INVALID_IDENTITY_RESPONSE','rest_api_failure','api_error'],
 ['MONITOR_TRANSPORT_UNAVAILABLE','local_transport_failure','transport_error'],
 ['MONITOR_TRANSPORT_DENIED','local_transport_failure','transport_error'],
 ['MONITOR_TRANSPORT_TIMEOUT','local_transport_failure','transport_error'],
 ['TIMEOUT','rest_unreachable_cause_unknown','unreachable'],
 ['EHOSTUNREACH','rest_unreachable_cause_unknown','unreachable']
]){
 test('error '+code+' has distinct diagnosis and never implies WAN failure',()=>{
  const result=run({restObservation:{...disconnected,errorCode:code}});
  assert.equal(result.rest,state);assert.equal(result.reason,reason);
  assert.equal(result.tunnel,'unknown');
  assert.equal(result.wan,'unknown');
  assert.equal(result.wanFailureInferredFromRest,false);
 });
}
test('recent independent authenticated tunnel success narrows REST failure without calling WAN offline',()=>{
 const result=run({restObservation:disconnected,tunnelObservation:tunnel('success')});
 assert.equal(result.tunnel,'reachable');assert.equal(result.reason,'rest_unreachable_tunnel_reachable');
 assert.equal(result.wan,'unknown');
});
test('independent authenticated tunnel failure is separate from unverified WAN',()=>{
 const result=run({restObservation:disconnected,tunnelObservation:tunnel('failure')});
 assert.equal(result.tunnel,'unreachable');assert.equal(result.reason,'rest_and_tunnel_unreachable');
 assert.equal(result.wan,'unknown');
});
test('RouterOS REST peer last-handshake is NOT an independent tunnel proof',()=>{
 for(const evidence of ['routeros_rest','vps_wireguard_handshake','independent_tcp']) {
  const result=run({restObservation:disconnected,tunnelObservation:{...tunnel('failure'),method:evidence}});
  assert.equal(result.tunnel,'unknown');
 }
});
test('stale and future evidence never becomes a health assessment',()=>{
 for(const delta of [-60001,1000]) {
  const old=new Date(NOW+delta).toISOString();
  const result=run({restObservation:{...validRest,observedAt:old},
   tunnelObservation:{...tunnel('failure'),observedAt:old}});
  assert.equal(result.rest,'unknown');assert.equal(result.tunnel,'unknown');
 }
});
test('malformed and missing error codes remain unknown',()=>{
 for(const errorCode of [undefined,null,12]) {
  const result=run({restObservation:{observedAt:at,outcome:'error',errorCode}});
  assert.equal(result.rest,'unknown');
 }
});
test('an unverified active WAN snapshot cannot be promoted by REST success',()=>{
 const snapshot={observedAt:at,equipmentStatus:'online',topology:'ipv4_simple_failover',
  routeScopeVerified:false,links:[]};
 assert.equal(run({restObservation:validRest,wanSnapshot:snapshot}).wan,'unknown');
});
test('WAN with verified independent evidence remains separate from REST outage',()=>{
 const links=[
  {classification:'wan_primary',interfaceId:'1',observedAt:at,operationalStatus:'down',
   pathVerified:false,activeMainRoute:false},
  {classification:'wan_secondary',interfaceId:'2',observedAt:at,operationalStatus:'up',
   pathVerified:true,activeMainRoute:true,internetStatus:'online',packetLoss:0}
 ];
 const wanSnapshot={observedAt:at,equipmentStatus:'online',topology:'ipv4_simple_failover',
  routeScopeVerified:true,links};
 const res=run({restObservation:disconnected,wanSnapshot});
 assert.equal(res.rest,'unreachable');assert.equal(res.tunnel,'unknown');
 assert.equal(res.wan,'secondary_active');assert.equal(res.wanFailureInferredFromRest,false);
});
test('old WAN observation does not survive a management error as proof',()=>{
 const older=new Date(NOW-120001).toISOString();
 const res=run({restObservation:disconnected,wanSnapshot:{
  observedAt:older,equipmentStatus:'online',topology:'ipv4_simple_failover',
  routeScopeVerified:true,links:[]}});
 assert.equal(res.wan,'unknown');
});
test('contradictory REST outcome is not accepted',()=>{
 assert.equal(run({restObservation:{...validRest,errorCode:'CONNECTION_ERROR'}}).rest,'unknown');
});
test('bad clocks are rejected deterministically',()=>{
 for(const bad of [undefined,NaN,Infinity]) {
  assert.throws(()=>diagnoseManagementPath({nowMs:bad}),/Invalid diagnostic clock/);
 }
});
