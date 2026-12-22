'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizePolicy,discoverProbePolicy}=require('../../../src/modules/monitoring/network/wanPolicyDiscovery');

function fixture(){
 const links=[
  {name:'ether1',sourceAddress:'192.168.15.200'},
  {name:'vlan250-claro',sourceAddress:'10.42.250.2'}
 ];
 const gateways=['192.168.15.1','10.42.250.1'];
 const names=['mkm-probe-vivo','mkm-probe-claro'];
 return {links,scopeSupported:true,mangle:[],
 tables:names.map(name=>({name,fib:'true',disabled:'false',invalid:'false'})),
 rules:links.flatMap((l,i)=>['8.8.8.8/32','1.1.1.1/32'].map(destination=>({
  'src-address':l.sourceAddress+'/32','dst-address':destination,table:names[i],
  action:'lookup-only-in-table',disabled:'false',inactive:'false',dynamic:'false'
 }))),
 routes:links.flatMap((l,i)=>[
  {'routing-table':names[i],'dst-address':'0.0.0.0/0',active:'true',disabled:'false',ecmp:'false',
   blackhole:'false',type:'unicast',distance:'1',gateway:gateways[i],'immediate-gw':gateways[i]+'%'+l.name},
  {'routing-table':names[i],'dst-address':'0.0.0.0/0',active:'false',disabled:'false',ecmp:'false',
   blackhole:'true',distance:'254'}
 ])};
}
test('normaliza strings REST sem comprovar caminho',()=>{
 assert.deepEqual(normalizePolicy(fixture()),{status:'candidate',reason:null,pathVerified:false});
});
for(const [name,mutate] of [
 ['DHCP alterado',s=>s.links[0].sourceAddress='192.168.15.201'],
 ['sem escopo confirmado',s=>delete s.scopeSupported],
 ['mangle ativo',s=>s.mangle.push({action:'mark-routing',disabled:'false'})],
 ['mangle incompleto',s=>s.mangle.push({action:'mark-routing'})],
 ['flag ausente',s=>delete s.routes[0].blackhole],
 ['seletor extra',s=>s.rules[0].interface='ether1'],
 ['regra dinâmica desconhecida',s=>delete s.rules[0].dynamic],
 ['regra inesperada',s=>s.rules[0].unexpected='x'],
 ['distância inválida',s=>s.routes[0].distance='1e0'],
 ['rota sem tabela',s=>s.routes.push({'dst-address':'10.0.0.0/24'})],
 ['tabela desabilitada',s=>s.tables[0].disabled='true'],
 ['lista inválida',s=>s.rules=null]
]){
 test(name,()=>{const s=fixture();mutate(s);const result=normalizePolicy(s);assert.equal(result.status,'unknown');assert.equal(result.pathVerified,false);});
}
function mockClient(s){return {
 getRoutingTables:async()=>s.tables,getRoutingRules:async()=>s.rules,
 getRoutes:async()=>s.routes,getMangleActions:async()=>s.mangle
};}
test('coleta não presume escopo suportado',async()=>{
 const s=fixture();assert.equal((await discoverProbePolicy(mockClient(s),s.links)).status,'unknown');
});
test('coleta com escopo externo continua candidata',async()=>{
 const s=fixture();assert.equal((await discoverProbePolicy(mockClient(s),s.links,{scopeSupported:true})).status,'candidate');
});
test('falha de leitura não equivale a outage',async()=>{
 const s=fixture();const c=mockClient(s);c.getRoutingRules=async()=>{throw Error('unavailable');};
 assert.deepEqual(await discoverProbePolicy(c,s.links,{scopeSupported:true}),{status:'unknown',reason:'policy_read_failed',pathVerified:false});
});
