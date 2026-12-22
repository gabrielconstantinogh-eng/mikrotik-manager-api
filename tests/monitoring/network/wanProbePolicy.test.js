const test=require('node:test');
const assert=require('node:assert/strict');
const {inspectProbePolicy}=require('../../../src/modules/monitoring/network/wanProbePolicy');
function fixture(){
 const links=[
  {name:'ether1',sourceAddress:'192.168.15.200',table:'probe-a',gateway:'192.168.15.1'},
  {name:'vlan250-claro',sourceAddress:'10.42.250.2',table:'probe-b',gateway:'10.42.250.1'}
 ];
 return {links,scopeSupported:true,routingMarks:0,
 tables:links.map(l=>({name:l.table,fib:true,disabled:false,invalid:false})),
 rules:links.flatMap(l=>['8.8.8.8','1.1.1.1'].map(t=>({source:l.sourceAddress+'/32',destination:t+'/32',table:l.table,action:'lookup-only-in-table',disabled:false,inactive:false,extraSelectors:false}))),
 routes:links.flatMap(l=>[
 {table:l.table,destination:'0.0.0.0/0',disabled:false,ecmp:false,kind:'unicast',active:true,distance:1,gateway:l.gateway,immediateGateway:l.gateway+'%'+l.name},
 {table:l.table,destination:'0.0.0.0/0',disabled:false,ecmp:false,kind:'blackhole',active:false,distance:254}
 ])};
}
test('exact policy is candidate, never verified',()=>assert.deepEqual(inspectProbePolicy(fixture()),{status:'candidate',reason:null,pathVerified:false}));
for(const [name,mutate] of [
 ['DHCP change',s=>s.links[0].sourceAddress='192.168.15.201'],
 ['fallback',s=>s.rules[0].action='lookup'],
 ['missing rule',s=>s.rules.pop()],
 ['extra rule',s=>s.rules.push({...s.rules[0]})],
 ['extra selector',s=>s.rules[0].extraSelectors=true],
 ['routing mark',s=>s.routingMarks=1],
 ['unknown scope',s=>delete s.scopeSupported],
 ['missing blackhole',s=>s.routes.pop()],
 ['wrong next hop',s=>s.routes[0].immediateGateway='192.168.15.1%ether2'],
 ['ECMP',s=>s.routes[0].ecmp=true],
 ['unknown route flag',s=>delete s.routes[0].disabled],
 ['disabled table',s=>s.tables[0].disabled=true],
 ['duplicate source',s=>s.links[1].sourceAddress=s.links[0].sourceAddress],
 ['extra specific route',s=>s.routes.push({...s.routes[0],destination:'8.8.8.8/32'})],
 ['null row',s=>s.rules[0]=null]
]){
 test(name,()=>{const s=fixture();mutate(s);const r=inspectProbePolicy(s);assert.equal(r.status,'unknown');assert.equal(r.pathVerified,false);});
}
