'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {buildDailyDigest:build}=require('../../src/modules/notifications/digest/dailyDigestEngine');
const from='2026-12-22T21:00:00Z',to='2026-12-23T21:00:00Z';
const e={eventId:'1',equipmentId:'4',interfaceId:'8',eventType:'link_packet_loss',severity:'warning',
 startedAt:'2026-12-22T20:30:00Z',resolvedAt:'2026-12-22T21:30:00Z'};
const run=(events,extra={})=>build({from,to,events,authorizedEquipmentIds:['4'],historyComplete:true,...extra});
test('clips duration at window boundary and deduplicates rows',()=>{
 const d=run([e,e]);assert.equal(d.opened,0);assert.equal(d.resolved,1);assert.equal(d.groups[0].incidentMs,1800000);
});
test('open critical and point transitions have separate counts',()=>{
 const d=run([{...e,eventId:'2',eventType:'equipment_unreachable',interfaceId:null,severity:'critical',startedAt:from,resolvedAt:null},
 {...e,eventId:'3',eventType:'wan_failover',startedAt:from,resolvedAt:from}]);
 assert.equal(d.opened,1);assert.equal(d.ongoing,1);assert.equal(d.transitions,1);
 assert.equal(d.groups[0].severity,'critical');
});
test('half-open window avoids double counting transitions at end',()=>{
 const d=run([{...e,startedAt:to,resolvedAt:null},{...e,eventId:'2',startedAt:from,resolvedAt:to}]);
 assert.equal(d.opened,1);assert.equal(d.resolved,0);assert.equal(d.ongoing,1);
});
test('unknown equipment, conflicting duplicate and incomplete history rejected',()=>{
 assert.throws(()=>run([{...e,equipmentId:'5'}]));
 assert.throws(()=>run([e,{...e,severity:'critical'}]));
 assert.throws(()=>run([],{historyComplete:false}));
});
test('empty report has zero counts without inventing availability',()=>{
 const d=run([]);assert.equal(d.affectedEquipmentCount,0);assert.equal(d.groups.length,0);assert.ok(!('availability' in d));
});
