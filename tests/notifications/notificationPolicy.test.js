'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {decideNotification,DEFAULT_COOLDOWN_MS}=
 require('../../src/modules/notifications/notificationPolicy');
const NOW=Date.parse('2026-12-22T19:00:00Z');
const base={eventType:'equipment_unreachable',eventAction:'opened',severity:'critical',
 recipientVerified:true,alertsEnabled:true,nowMs:NOW};
const decide=overrides=>decideNotification({...base,...overrides});
test('never send without explicit verified recipient and enabled alerts',()=>{
 for(const overrides of [{recipientVerified:false},{alertsEnabled:false},
  {recipientVerified:null},{alertsEnabled:undefined}]){
  assert.deepEqual(decide(overrides),{enqueue:false,reason:'delivery_not_authorized'});
 }
});
test('management unreachable is its own event, not ISP failure',()=>{
 assert.equal(decide({}).enqueue,true);
 for(const eventType of ['link_interface_down','link_internet_down','wan_failover',
  'wan_all_links_unavailable']){
  const eventAction=eventType==='wan_failover'?'occurred':'opened';
  const result=decide({eventType,eventAction,managementState:'offline',pathVerified:true,routeScopeVerified:true});
  assert.equal(result.enqueue,false);
  assert.equal(result.reason,'management_unavailable');
 }
});
test('management online alone does not prove a WAN',()=>{
 const r=decide({eventType:'wan_failover',eventAction:'occurred',
  managementState:'online',pathVerified:false,routeScopeVerified:true});
 assert.equal(r.reason,'wan_evidence_unverified');
});
test('WAN requires path and routing scope independently verified',()=>{
 for(const opts of [{pathVerified:false,routeScopeVerified:true},
                    {pathVerified:true,routeScopeVerified:false}]){
  const r=decide({eventType:'wan_failover',eventAction:'occurred',managementState:'online',...opts});
  assert.equal(r.enqueue,false);assert.equal(r.reason,'wan_evidence_unverified');
 }
 assert.equal(decide({eventType:'wan_failover',eventAction:'occurred',
  managementState:'online',pathVerified:true,routeScopeVerified:true}).enqueue,true);
});
test('link interface can be notified without pretending internet probe is verified',()=>{
 const r=decide({eventType:'link_interface_down',managementState:'online'});
 assert.equal(r.enqueue,true);
 for(const type of ['link_internet_down','link_packet_loss','link_high_latency']){
  assert.equal(decide({eventType:type,managementState:'online'}).reason,
   'quality_path_unverified');
 }
});
test('duplicate notifications are suppressed for thirty minutes',()=>{
 const prev={createdAt:new Date(NOW-DEFAULT_COOLDOWN_MS+1),severity:'critical'};
 assert.equal(decide({previous:prev}).reason,'cooldown');
 assert.equal(decide({previous:{...prev,createdAt:new Date(NOW-DEFAULT_COOLDOWN_MS)}}).enqueue,true);
});
test('severity escalation bypasses cooldown',()=>{
 const prev={createdAt:new Date(NOW-1000),severity:'warning'};
 assert.equal(decide({previous:prev,severity:'critical'}).enqueue,true);
 assert.equal(decide({previous:{...prev,severity:'critical'},severity:'warning'}).reason,'cooldown');
});
test('confirmed recovery bypasses cooldown',()=>{
 const previous={createdAt:new Date(NOW-1000),severity:'critical'};
 assert.deepEqual(decide({eventAction:'resolved',previous}),{enqueue:true,reason:'recovery'});
 for(const type of ['wan_failback','wan_connectivity_restored']){
  assert.equal(decide({eventType:type,eventAction:'occurred',managementState:'online',
   pathVerified:true,routeScopeVerified:true,previous}).reason,'recovery');
 }
});
test('silencing suppresses opening AND recovery until expiration',()=>{
 const end=new Date(NOW+1000).toISOString();
 for(const eventAction of ['opened','resolved']){
  assert.equal(decide({eventAction,silencedUntil:end}).reason,'silenced');
 }
 assert.equal(decide({silencedUntil:new Date(NOW).toISOString()}).enqueue,true);
});
test('unknown silence, previous delivery or clock fails closed',()=>{
 for(const silencedUntil of ['invalid',new Date(),'', '2026-01-01']){
  assert.equal(decide({silencedUntil}).enqueue,false);
 }
 for(const previous of [{createdAt:new Date(NOW+1000),severity:'critical'},
   {createdAt:'bad',severity:'critical'}, {createdAt:new Date(NOW-1000),severity:'unknown'}]){
  assert.equal(decide({previous}).reason,'previous_invalid');
 }
 assert.equal(decide({nowMs:NaN}).reason,'invalid_clock_or_policy');
 assert.equal(decide({cooldownMs:-1}).reason,'invalid_clock_or_policy');
});
test('invalid event transitions or unknown types cannot enqueue',()=>{
 for(const data of [
  {eventType:'unrecognized'},{eventAction:'occurred'},
  {eventType:'wan_failover',eventAction:'opened'},
  {eventType:'wan_failback',eventAction:'resolved'},
  {severity:'emergency'}]){
  assert.equal(decide({...data,managementState:'online',pathVerified:true,routeScopeVerified:true}).enqueue,false);
 }
});
test('all decisions are immutable and contain no arbitrary details',()=>{
 const r=decide({message:'private','token':'secret'});
 assert.equal(Object.isFrozen(r),true);
 assert.equal(JSON.stringify(r).includes('private'),false);
});
