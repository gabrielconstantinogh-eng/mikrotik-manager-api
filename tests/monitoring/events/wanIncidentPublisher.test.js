'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {publishWanIncident}=require('../../../src/modules/monitoring/events/wanIncidentPublisher');
const at='2026-12-16T01:52:40.040Z';
const fixture={type:'failover',from:'primary_active',to:'secondary_active',activeInterfaceId:'2',confirmedAt:at};
function harness(){const calls=[];return {calls,client:{query:async(sql,args)=>{calls.push({sql,args});return {rowCount:1};}}};}
test('failover is a point event with no independent commit',async()=>{
 const h=harness();await publishWanIncident(h.client,'4',fixture);
 assert.equal(h.calls.length,1);const {sql,args}=h.calls[0];
 assert.match(sql,/INSERT INTO monitoring_events/);
 assert.match(sql,/ON CONFLICT\(equipment_id,event_type\)/);
 assert.deepEqual(args.slice(0,4),['4','wan_failover','warning','Contingência WAN ativada.']);
 assert.deepEqual(args.slice(-2),[at,at]);
 assert.equal(JSON.parse(args[4]).activeInterfaceId,'2');
});
test('outage remains open and uses partial unique index',async()=>{
 const h=harness();await publishWanIncident(h.client,'4',{...fixture,type:'all_links_unavailable',to:'all_links_unavailable',activeInterfaceId:null});
 assert.equal(h.calls.length,1);assert.equal(h.calls[0].args.at(-1),null);
 assert.match(h.calls[0].sql,/WHERE interface_id IS NULL AND resolved_at IS NULL DO NOTHING/);
});
test('recovery closes only older open outage on same equipment',async()=>{
 const h=harness();await publishWanIncident(h.client,'4',{...fixture,type:'connectivity_restored',from:'all_links_unavailable'});
 assert.equal(h.calls.length,2);const {sql,args}=h.calls[0];
 assert.match(sql,/equipment_id=\$1 AND interface_id IS NULL/);
 assert.match(sql,/event_type='wan_all_links_unavailable' AND resolved_at IS NULL/);
 assert.match(sql,/started_at < \$2::timestamptz/);
 assert.deepEqual(args,['4',at]);
 assert.equal(h.calls[1].args[1],'wan_connectivity_restored');
});
test('invalid transition never reaches SQL',async()=>{
 const h=harness();await assert.rejects(publishWanIncident(h.client,'4',{...fixture,to:'primary_active'}));
 assert.equal(h.calls.length,0);
});
test('publication errors propagate to transaction owner',async()=>{
 await assert.rejects(publishWanIncident({query:async()=>{throw Error('fixture');}},'4',fixture),/fixture/);
});
