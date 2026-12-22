'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {saveWanDiagnostic}=require('../../../src/modules/monitoring/network/wanStateRepository');
const fixture=()=>({equipmentId:'4',observedAt:'2026-12-16T01:52:40.040Z',
 mainRouteEvidence:{status:'observed',interfaceId:'8'},
 probePolicy:{status:'unknown',reason:'unsupported_policy_scope',pathVerified:false}});
function harness({enabled=true,link=true,written=true,fail=false}={}){
 const calls=[];
 const database={connect:async()=>({
  async query(sql,args){calls.push({sql,args});
   if(sql.includes('FROM monitoring_settings'))return {rowCount:Number(enabled)};
   if(sql.includes('FROM monitoring_interfaces'))return {rowCount:Number(link)};
   if(sql.includes('INSERT INTO monitoring_wan_state')){
    if(fail)throw Error('fixture');
    return {rowCount:Number(written)};
   }
   return {rowCount:0};
  },
  release(){calls.push({sql:'release'});}
 })};
 return {database,calls};
}
test('persiste diagnóstico com lock e upsert monotônico',async()=>{
 const h=harness();
 assert.equal(await saveWanDiagnostic(h.database,fixture()),true);
 const insert=h.calls.find(c=>c.sql.includes('INSERT INTO'));
 assert.match(insert.sql,/observed_at < EXCLUDED.observed_at/);
 assert.deepEqual(insert.args,['4','2026-12-16T01:52:40.040Z','observed','8','unknown','unsupported_policy_scope']);
 assert.deepEqual(h.calls.slice(-2).map(c=>c.sql),['COMMIT','release']);
});
for(const [name,options] of [['desabilitado',{enabled:false}],['interface não elegível',{link:false}],['observação antiga ou repetida',{written:false}]]){
 test(name,async()=>{const h=harness(options);assert.equal(await saveWanDiagnostic(h.database,fixture()),false);
 assert.deepEqual(h.calls.slice(-2).map(c=>c.sql),['COMMIT','release']);});
}
test('rollback em falha de gravação',async()=>{const h=harness({fail:true});
 await assert.rejects(saveWanDiagnostic(h.database,fixture()),/fixture/);
 assert.deepEqual(h.calls.slice(-2).map(c=>c.sql),['ROLLBACK','release']);});
test('não permite caminho verificado',async()=>{const h=harness();const s=fixture();s.probePolicy.pathVerified=true;
 await assert.rejects(saveWanDiagnostic(h.database,s));assert.equal(h.calls.length,0);});
test('não aceita interface associada a evidência unknown',async()=>{const h=harness();const s=fixture();s.mainRouteEvidence.status='unknown';
 await assert.rejects(saveWanDiagnostic(h.database,s));assert.equal(h.calls.length,0);});
test('rejeita identificador fora de bigint',async()=>{const h=harness();const s=fixture();s.equipmentId='9223372036854775808';
 await assert.rejects(saveWanDiagnostic(h.database,s));assert.equal(h.calls.length,0);});
