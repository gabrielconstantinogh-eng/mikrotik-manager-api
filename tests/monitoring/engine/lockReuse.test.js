const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {acquireMonitoringLock,MONITORING_LOCK_ID,getLockStats}=require('../../../src/modules/monitoring/engine/monitoringLockService');
const {readLockReuse}=require('../../../src/modules/monitoring/engine/engineConfig');

function harness(options={}) {
    const client=new EventEmitter();
    const released=[],queries=[];
    let lost=0;
    client.query=async(sql)=>{
        queries.push(sql);
        if(sql.includes('pg_try_advisory_lock')){
            if(options.acquireError)throw Error('acquire error');
            return {rows:[{acquired:options.acquired??true}]};
        }
        if(sql.includes('pg_advisory_unlock')){
            if(options.unlockError)throw Error('unlock error');
            if(options.lossDuringUnlock)client.emit('end');
            return {rows:[{released:options.unlocked??true}]};
        }
        if(sql.includes('pg_locks')){
            if(options.checkError)throw Error('check error');
            if(options.lossDuringCheck)client.emit('end');
            return {rows:[{clean:options.clean??true}]};
        }
        assert.fail('Unexpected query');
    };
    client.release=discard=>released.push(discard);
    return {client,released,queries,lost:()=>lost,
        acquire:(id='-42',reuse=true)=>acquireMonitoringLock({connect:async()=>client},()=>lost++,id,{reuse})};
}
test('Flag de reuso é opt-in e validada',()=>{
    assert.equal(readLockReuse({}),false);
    assert.equal(readLockReuse({MONITORING_REUSE_LOCK_CONNECTIONS:'1'}),true);
    assert.throws(()=>readLockReuse({MONITORING_REUSE_LOCK_CONNECTIONS:'yes'}));
});
test('Lock de equipamento retorna sessão apenas após unlock e verificação',async()=>{
    const h=harness(), before=getLockStats();
    const lock=await h.acquire();
    assert.deepEqual(h.released,[]);
    await lock.release();await lock.release();
    assert.equal(h.queries.length,3);
    assert.deepEqual(h.released,[false]);
    assert.equal(h.client.listenerCount('error'),0);
    assert.equal(h.client.listenerCount('end'),0);
    assert.equal(getLockStats().returned-before.returned,1);
});
test('Lock global permanece descartável, mesmo com reuso habilitado',async()=>{
    const h=harness();await (await h.acquire(MONITORING_LOCK_ID)).release();
    assert.equal(h.queries.length,2);assert.deepEqual(h.released,[true]);
});
test('Flag desabilitada preserva descarte',async()=>{
    const h=harness();await (await h.acquire('-42',false)).release();
    assert.equal(h.queries.length,2);assert.deepEqual(h.released,[true]);
});
test('Lock ocupado e aquisição com erro descartam a sessão',async()=>{
    const busy=harness({acquired:false});assert.equal(await busy.acquire(),null);
    assert.deepEqual(busy.released,[true]);
    const failed=harness({acquireError:true});await assert.rejects(failed.acquire(),/acquire error/);
    assert.deepEqual(failed.released,[true]);
});
for(const options of [{unlocked:false},{unlockError:true},{clean:false},{checkError:true},{lossDuringUnlock:true},{lossDuringCheck:true}]){
    test('Não reutiliza sessão incerta: '+Object.keys(options)[0],async()=>{
        const h=harness(options),lock=await h.acquire();
        await assert.rejects(lock.release());
        assert.deepEqual(h.released,[true]);assert.equal(h.lost(),0);
        await lock.release();assert.deepEqual(h.released,[true]);
    });
}
test('Perda durante trabalho notifica uma vez e descarta sem tentar unlock',async()=>{
    const h=harness(),lock=await h.acquire();
    h.client.emit('error',Error('lost'));h.client.emit('end');
    assert.equal(h.lost(),1);await lock.release();
    assert.equal(h.queries.length,1);assert.deepEqual(h.released,[true]);
});
