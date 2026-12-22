const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readEngineConfig,readPoolMax,nextAnchor}=require('../../../src/modules/monitoring/engine/engineConfig');
const Scheduler=require('../../../src/modules/monitoring/engine/monitoringScheduler');
const {probeLink}=require('../../../src/modules/monitoring/network/linkProbeService');
test('Configuração padrão preserva engine homologado',()=>{
    assert.deepEqual(readEngineConfig({}),{workers:3,tickMs:2000,startCadence:false,pingParallel:false,wanDiagnostics:false});
    assert.equal(readPoolMax({}),10);
});
test('Configuração experimental valida orçamento do pool e rejeita valores inválidos',()=>{
    assert.deepEqual(readEngineConfig({MONITORING_WORKERS:'12',DB_POOL_MAX:'32',MONITORING_TICK_MS:'250',MONITORING_START_CADENCE:'1',MONITORING_PARALLEL_PING:'1'}),{workers:12,tickMs:250,startCadence:true,pingParallel:true,wanDiagnostics:false});
    for(const env of [{MONITORING_WORKERS:'12'},{MONITORING_WORKERS:'13',DB_POOL_MAX:'40'},{DB_POOL_MAX:'9'},{MONITORING_TICK_MS:'0'},{MONITORING_START_CADENCE:'yes'}])assert.throws(()=>readEngineConfig(env));
});
test('Cadência de início preserva intervalo sem catch-up após coleta longa',()=>{
    assert.equal(nextAnchor(1000,4000,30000,true),1000);
    assert.equal(nextAnchor(1000,4000,30000,false),4000);
    assert.equal(nextAnchor(1000,40000,30000,true)+30000,40500);
});
test('Paralelismo limitado a dois destinos mantém agregação e erro parcial',async()=>{
    let active=0,peak=0;
    const gates=[];
    const client={ping:async({address})=>{
        active++;peak=Math.max(peak,active);
        const gate=Promise.withResolvers();gates.push(gate);
        await gate.promise;active--;
        if(address==='1.1.1.1')throw Object.assign(new Error('timeout'),{code:'TIMEOUT'});
        return [{sent:'3',received:'3','avg-rtt':'10ms','min-rtt':'9ms','max-rtt':'11ms'}];
    }};
    const pending=probeLink(client,{interfaceName:'wan1',sourceAddress:'192.0.2.2'},{parallel:true});
    assert.equal(gates.length,2);assert.equal(peak,2);
    for(const gate of gates)gate.resolve();
    const result=await pending;
    assert.equal(result.probeStatus,'unknown');assert.equal(result.sent,3);
    assert.equal(result.probes[1].error,'TIMEOUT');
});
test('Scheduler respeita limite configurado e não sobrepõe equipamentos',async()=>{
    const items=Array.from({length:15},(_,i)=>({equipment_id:String(i+1),status:'unknown',last_check_at:null}));
    const scheduler=new Scheduler({listEnabledEquipments:async()=>items},readEngineConfig({MONITORING_WORKERS:'12',DB_POOL_MAX:'32'}));
    scheduler.running=true;scheduler.log=()=>{};
    const gates=[];
    scheduler.monitorEquipmentWithLock=async()=>{const gate=Promise.withResolvers();gates.push(gate);await gate.promise;};
    try{await scheduler.tick();assert.equal(scheduler.inFlight.size,12);await scheduler.tick();assert.equal(gates.length,12);}
    finally{const stop=scheduler.stop();for(const gate of gates)gate.resolve();await stop;}
    assert.equal(scheduler.inFlight.size,0);
});

test('Diagnóstico WAN é opt-in estrito',()=>{
 assert.equal(readEngineConfig({MONITORING_WAN_DIAGNOSTICS:'1'}).wanDiagnostics,true);
 assert.equal(readEngineConfig({MONITORING_WAN_DIAGNOSTICS:'0'}).wanDiagnostics,false);
 assert.throws(()=>readEngineConfig({MONITORING_WAN_DIAGNOSTICS:'yes'}));
});
