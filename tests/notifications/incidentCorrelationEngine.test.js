'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {correlateLinkIncidents:correlate}=require('../../src/modules/notifications/correlation/incidentCorrelationEngine');
const now=Date.parse('2026-12-23T12:00:00Z'),iso=n=>new Date(n).toISOString();
const row=(id,min,type='link_interface_down',length=1)=>({eventId:String(id),equipmentId:'4',interfaceId:'8',eventType:type,
 startedAt:iso(now-min*60000),resolvedAt:iso(now-(min-length)*60000)});
const run=(events,extra={})=>correlate({equipmentId:'4',interfaceId:'8',events,asOf:iso(now),historyComplete:true,...extra});
test('three distinct outages in one hour trigger',()=>{
 const r=run([row(1,50),row(2,30),row(3,10)]);assert.equal(r.hourCount,3);assert.equal(r.trigger,true);
});
test('five separate outages in 24 hours trigger',()=>{
 const r=run([row(1,600),row(2,500),row(3,400),row(4,300),row(5,200)]);assert.equal(r.dayCount,5);assert.equal(r.trigger,true);
});
test('duplicate rows and overlapping interface/internet symptoms count once',()=>{
 const a=row(1,50,'link_interface_down',10),b=row(2,45,'link_internet_down',10);
 const r=run([a,a,b,row(3,10)]);assert.equal(r.hourCount,2);assert.equal(r.trigger,false);
});
test('persisted episode marker prevents repeated alerts',()=>{
 assert.equal(run([row(1,50),row(2,30),row(3,10)],{lastAlertAt:iso(now-60000)}).trigger,false);
});
test('scope, future timestamps, incomplete history fail closed',()=>{
 assert.throws(()=>run([{...row(1,10),interfaceId:'9'}]));
 assert.throws(()=>run([row(1,-1)]));
 assert.equal(run([],{historyComplete:false}).trigger,false);
});
