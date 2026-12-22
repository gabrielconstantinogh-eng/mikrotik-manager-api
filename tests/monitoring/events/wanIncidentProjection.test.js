'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {projectWanIncident}=require('../../../src/modules/monitoring/events/wanIncidentProjection');
const at='2026-12-16T01:52:40.040Z';
const cases=[
 ['failover','primary_active','secondary_active','2','wan_failover','warning',at,false],
 ['failback','secondary_active','primary_active','1','wan_failback','info',at,false],
 ['all_links_unavailable','secondary_active','all_links_unavailable',null,'wan_all_links_unavailable','critical',null,false],
 ['connectivity_restored','all_links_unavailable','secondary_active','2','wan_connectivity_restored','info',at,true]
];
for(const [type,from,to,activeInterfaceId,eventType,severity,resolvedAt,resolveOutage] of cases){
 test(type+' projection',()=>{
 const result=projectWanIncident({type,from,to,activeInterfaceId,confirmedAt:at,secret:'ignored'});
 assert.equal(result.eventType,eventType);assert.equal(result.severity,severity);
 assert.equal(result.startedAt,at);assert.equal(result.resolvedAt,resolvedAt);
 assert.equal(result.resolveOutage,resolveOutage);
 assert.deepEqual(result.details,{fromState:from,toState:to,activeInterfaceId,confirmedAt:at,source:'wan_transition'});
 });
}
const valid={type:'failover',from:'primary_active',to:'secondary_active',activeInterfaceId:'2',confirmedAt:at};
for(const [name,change] of [
 ['unknown type',{type:'unknown'}],['prototype key',{type:'constructor'}],
 ['wrong state',{from:'secondary_active'}],['same state',{to:'primary_active'}],
 ['missing active interface',{activeInterfaceId:null}],['invalid bigint',{activeInterfaceId:'9223372036854775808'}],
 ['invalid timestamp',{confirmedAt:'bad'}],['noncanonical timestamp',{confirmedAt:'2026-12-16T01:52:40Z'}]
])test(name,()=>assert.throws(()=>projectWanIncident({...valid,...change}),/Invalid confirmed WAN transition/));
test('total outage rejects active interface',()=>assert.throws(()=>projectWanIncident({...valid,type:'all_links_unavailable',to:'all_links_unavailable'})));
