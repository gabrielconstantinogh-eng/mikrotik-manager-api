'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {decideEmailNotification:decide}=require('../../src/modules/notifications/email/emailNotificationPolicy');
const base={eventType:'equipment_unreachable',eventAction:'opened',severity:'critical',
 recipientVerified:true,alertsEnabled:true,urgentEnabled:true,digestEnabled:true,nowMs:Date.now(),
 managementState:'online',pathVerified:true,routeScopeVerified:true};
test('critical management outage is immediate and recovery requires accepted opening',()=>{
 assert.equal(decide(base).route,'immediate');
 assert.equal(decide({...base,eventAction:'resolved'}).route,'digest');
 assert.equal(decide({...base,eventAction:'resolved',openingAccepted:true}).route,'immediate');
});
test('quality events and normal failover/failback are consolidated',()=>{
 for(const eventType of ['link_packet_loss','link_high_latency','wan_failover','wan_failback','wan_connectivity_restored'])
  assert.equal(decide({...base,eventType,eventAction:eventType.startsWith('wan_')?'occurred':'opened'}).route,'digest');
});
test('isolated redundant link vs recurrence or unknown redundancy',()=>{
 const input={...base,eventType:'link_internet_down',redundancyVerified:true};
 assert.equal(decide(input).route,'digest');
 assert.equal(decide({...input,recurrenceTriggered:true}).route,'immediate');
 assert.equal(decide({...input,redundancyVerified:false}).route,'immediate');
});
test('authorization, silence and evidence are never bypassed',()=>{
 for(const extra of [{recipientVerified:false},{alertsEnabled:false},{silencedUntil:new Date(base.nowMs+1000).toISOString()},
 {eventType:'link_packet_loss',pathVerified:false},{eventType:'wan_all_links_unavailable',routeScopeVerified:false},
 {eventType:'wireguard_down'},{eventType:'link_interface_down',managementState:'unknown'}])
  assert.equal(decide({...base,...extra}).route,'none');
});
test('cooldown retains digest but not immediate; opt-outs respected',()=>{
 assert.equal(decide({...base,previous:{createdAt:new Date(base.nowMs-1000),severity:'critical'}}).route,'digest');
 assert.equal(decide({...base,urgentEnabled:false,digestEnabled:false}).route,'none');
 assert.equal(decide({...base,urgentEnabled:false}).route,'digest');
});
