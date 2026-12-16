const test = require('node:test');
const assert = require('node:assert/strict');
const { inspectMainDefaultRoutes } = require('../../../src/modules/monitoring/network/wanRouteEvidence');
const { advanceWanTransition } = require('../../../src/modules/monitoring/network/wanTransition');

const interfaces = [{name:'ether1',interfaceId:'1'},{name:'ether2',interfaceId:'2'}];
const route = {'dst-address':'0.0.0.0/0','routing-table':'main',active:'true',disabled:'false',ecmp:'false','immediate-gw':'192.0.2.1%ether1'};
test('main default resolved by immediate gateway',()=>assert.equal(inspectMainDefaultRoutes([route],interfaces).interfaceId,'1'));
test('other table does not select main default',()=>assert.equal(inspectMainDefaultRoutes([{...route,'routing-table':'backup'}],interfaces).status,'unknown'));
test('recursive gateway uses resolved interface',()=>assert.equal(inspectMainDefaultRoutes([{...route,gateway:'203.0.113.1','immediate-gw':'192.0.2.1%ether2'}],interfaces).interfaceId,'2'));
for(const [name, rows] of [
 ['duplicate active',[route,{...route,'immediate-gw':'192.0.2.1%ether2'}]],
 ['ECMP',[{...route,ecmp:'true'}]],
 ['missing ECMP evidence',[{...route,ecmp:undefined}]],
 ['missing table',[{...route,'routing-table':undefined}]],
 ['unresolved next hop',[{...route,'immediate-gw':'192.0.2.1'}]],
 ['disabled active',[{...route,disabled:'true'}]],
 ['blackhole',[{...route,blackhole:'true'}]],
 ['multiple gateways',[{...route,'immediate-gw':'192.0.2.1%ether1,192.0.2.2%ether2'}]]
]) test(name,()=>assert.equal(inspectMainDefaultRoutes(rows,interfaces).status,'unknown'));

const base=Date.parse('2026-12-15T12:00:00Z');
function step(state, seconds, mode, extra={}) {
 const nowMs=base+seconds*1000, observedAt=new Date(nowMs).toISOString();
 const links=interfaces.map((i,index)=>({...i,classification:index?'wan_secondary':'wan_primary',
 observedAt,activeMainRoute:mode==='primary'?index===0:mode==='secondary'?index===1:false,
 operationalStatus:'up',pathVerified:true,internetStatus:mode==='down'||(mode==='secondary'&&!index)?'offline':'online',
 packetLoss:mode==='down'||(mode==='secondary'&&!index)?100:0}));
 return advanceWanTransition(state,{observedAt,equipmentStatus:mode==='unknown'?'offline':'online',
 topology:'ipv4_simple_failover',routeScopeVerified:true,links,...extra},{nowMs});
}
function baseline(mode='primary'){return step(step(null,0,mode).state,30,mode).state;}
test('startup on secondary is not failover',()=>assert.equal(step(step(null,0,'secondary').state,30,'secondary').event,null));
test('confirmed failover and failback',()=>{
 const first=step(baseline(),60,'secondary');assert.equal(first.event,null);
 const second=step(first.state,90,'secondary');assert.equal(second.event.type,'failover');
 const third=step(second.state,120,'primary');assert.equal(third.event,null);
 assert.equal(step(third.state,150,'primary').event.type,'failback');
});
test('duplicate cannot confirm',()=>{
 const first=step(baseline(),60,'secondary');
 const second=step(first.state,60,'secondary');assert.equal(second.ignored,true);assert.equal(second.event,null);
});
test('unknown interrupts pending sequence',()=>{
 let s=step(baseline(),60,'secondary').state;
 s=step(s,90,'unknown').state;
 assert.equal(step(s,120,'secondary').event,null);
});
test('gap re-establishes baseline without event',()=>{
 const first=step(baseline(),300,'secondary');
 assert.equal(step(first.state,330,'secondary').event,null);
});
test('outage and restoration',()=>{
 let a=step(baseline(),60,'down');a=step(a.state,90,'down');assert.equal(a.event.type,'all_links_unavailable');
 let b=step(a.state,120,'primary');b=step(b.state,150,'primary');assert.equal(b.event.type,'connectivity_restored');
});
