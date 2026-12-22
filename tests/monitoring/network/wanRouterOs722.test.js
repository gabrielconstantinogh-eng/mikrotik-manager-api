'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {LAB_FLAG_PROFILE,restFlag}=require('../../../src/modules/monitoring/network/wanRestFlags');
const {inspectMainDefaultRoutes}=require('../../../src/modules/monitoring/network/wanRouteEvidence');
const {normalizePolicy}=require('../../../src/modules/monitoring/network/wanPolicyDiscovery');
const interfaces=[{name:'ether1',interfaceId:'1'},{name:'vlan250-claro',interfaceId:'2'}];
function capture(){
 const main=[
  {'dst-address':'0.0.0.0/0','routing-table':'main',gateway:'10.42.250.1','immediate-gw':'10.42.250.1%vlan250-claro',distance:'2',dynamic:'false',inactive:'false'},
  {'dst-address':'0.0.0.0/0','routing-table':'main',gateway:'192.168.15.1','immediate-gw':'192.168.15.1%ether1',distance:'1',active:'true',dynamic:'true',inactive:'false'}
 ];
 const links=[{name:'ether1',sourceAddress:'192.168.15.200'}, {name:'vlan250-claro',sourceAddress:'10.42.250.2'}];
 const tables=[
  {'.id':'*0',name:'main',dynamic:'true',fib:'',invalid:'false'},
  {'.id':'*402',name:'mkm-probe-vivo',fib:'',invalid:'false'},
  {'.id':'*403',name:'mkm-probe-claro',fib:'',invalid:'false'}
 ];
 const rules=[
  {'.id':'*5',action:'lookup-only-in-table','dst-address':'8.8.8.8/32',inactive:'false','src-address':'192.168.15.200/32',table:'mkm-probe-vivo'},
  {'.id':'*6',action:'lookup-only-in-table','dst-address':'1.1.1.1/32',inactive:'false','src-address':'192.168.15.200/32',table:'mkm-probe-vivo'},
  {'.id':'*7',action:'lookup-only-in-table','dst-address':'8.8.8.8/32',inactive:'false','src-address':'10.42.250.2/32',table:'mkm-probe-claro'},
  {'.id':'*8',action:'lookup-only-in-table','dst-address':'1.1.1.1/32',inactive:'false','src-address':'10.42.250.2/32',table:'mkm-probe-claro'}
 ];
 const routes=[...main];
 for(const [table,gateway,name] of [
  ['mkm-probe-vivo','192.168.15.1','ether1'],
  ['mkm-probe-claro','10.42.250.1','vlan250-claro']
 ]){
  routes.push({'dst-address':'0.0.0.0/0','routing-table':table,gateway,'immediate-gw':gateway+'%'+name,distance:'1',active:'true',dynamic:'false',inactive:'false'});
  routes.push({'dst-address':'0.0.0.0/0','routing-table':table,'immediate-gw':'',distance:'254',blackhole:'',dynamic:'false',inactive:'false'});
 }
 return {links,tables,rules,routes,mangle:[],scopeSupported:true,restFlagProfile:LAB_FLAG_PROFILE};
}
test('lab 7.22.2 empty presence flags and omission are narrow and explicit',()=>{
 assert.equal(restFlag({fib:''},'fib',LAB_FLAG_PROFILE),true);
 assert.equal(restFlag({blackhole:''},'blackhole',LAB_FLAG_PROFILE),true);
 assert.equal(restFlag({},'blackhole',LAB_FLAG_PROFILE),false);
 assert.equal(restFlag({},'blackhole'),null);
 assert.equal(restFlag({fib:''},'fib'),null);
 assert.equal(restFlag({active:'unexpected'},'active',LAB_FLAG_PROFILE),null);
 assert.equal(restFlag({active:''},'not_a_flag',LAB_FLAG_PROFILE),null);
});
test('observed LAB-MIKROTIK defaults resolve main Vivo only under pinned lab profile',()=>{
 const s=capture();
 assert.deepEqual(inspectMainDefaultRoutes(s.routes,interfaces,{restFlagProfile:LAB_FLAG_PROFILE}),
  {status:'observed',interfaceId:'1',reason:null});
 assert.equal(inspectMainDefaultRoutes(s.routes,interfaces).status,'unknown');
});
test('lab failover observation selects Claro without assuming routes of other tables',()=>{
 const s=capture();delete s.routes[1].active;s.routes[0].active='true';
 assert.equal(inspectMainDefaultRoutes(s.routes,interfaces,{restFlagProfile:LAB_FLAG_PROFILE}).interfaceId,'2');
 s.routes[1].active='true';
 assert.equal(inspectMainDefaultRoutes(s.routes,interfaces,{restFlagProfile:LAB_FLAG_PROFILE}).status,'unknown');
});
test('real REST projection passes schema check but does not verify packet path',()=>{
 const s=capture();
 assert.deepEqual(normalizePolicy(s),{status:'candidate',reason:null,pathVerified:false});
 assert.equal(normalizePolicy({...s,scopeSupported:false}).status,'unknown');
 assert.equal(normalizePolicy({...s,restFlagProfile:null}).status,'unknown');
});
for(const [name,mutate] of [
 ['unrecognized active flag',s=>s.routes[3].active='maybe'],
 ['modified gateway',s=>s.routes[2].gateway='192.168.15.254'],
 ['missing blackhole',s=>delete s.routes[3].blackhole],
 ['unexpected routing selector',s=>s.rules[0]['routing-mark']='foo'],
 ['unexpected extra rule',s=>s.rules.push({...s.rules[0]})],
 ['unexpected enabled mangle',s=>s.mangle.push({action:'mark-routing'})],
 ['disabled table',s=>s.tables[1].disabled=''],
 ['missing FIB',s=>delete s.tables[1].fib],
 ['disabled rule',s=>s.rules[0].disabled=''],
 ['invalid next hop',s=>s.routes[2]['immediate-gw']='192.168.15.1%vlan250-claro']
]){
 test('lab profile fails closed: '+name,()=>{
  const s=capture();mutate(s);
  assert.equal(normalizePolicy(s).status,'unknown');
  assert.equal(normalizePolicy(s).pathVerified,false);
 });
}
