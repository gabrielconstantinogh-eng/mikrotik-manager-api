const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRenewalPlanner}=require('../../src/modules/certificates/renewalPlanner');

test('Planejador desabilitado por padrão não acessa o banco',async()=>{
    const pool={query:async()=>{throw Error('unexpected');}};
    for(const enabled of [undefined,false,'1'])
        assert.deepEqual(await createRenewalPlanner(pool,{enabled}).planDue(),{created:0,existing:0,skipped:0});
});
test('Planeja somente IDs do banco e distingue repetição e inelegibilidade',async()=>{
    const calls=[];
    const results=[{id:'4',created:true},{id:'5',created:false},null];
    const pool={query:async(sql,args)=>{
        calls.push({sql,args});
        return {rows:args?[{result:results.shift()}]:['1','2','3'].map(reservation_id=>({reservation_id}))};
    }};
    assert.deepEqual(await createRenewalPlanner(pool,{enabled:true}).planDue(),{created:1,existing:1,skipped:1});
    assert.deepEqual(calls.slice(1).map(c=>c.args),[['1'],['2'],['3']]);
    assert.ok(calls.slice(1).every(c=>c.sql.includes('$1::bigint')));
});
test('Recusa lista inválida integralmente antes de criar intenções',async()=>{
    for(const ids of [['1','1'],['1','2;DROP'],['9223372036854775808'],Array.from({length:252},(_,i)=>String(i+1))]){
        let calls=0;
        const pool={query:async()=>{calls++;return {rows:ids.map(reservation_id=>({reservation_id}))};}};
        await assert.rejects(createRenewalPlanner(pool,{enabled:true}).planDue(),/INVALID_RENEWAL_WORK_LIST/);
        assert.equal(calls,1);
    }
});
test('Falha de banco não vira sucesso nem é ocultada',async()=>{
    const pool={query:async()=>{throw Error('db');}};
    await assert.rejects(createRenewalPlanner(pool,{enabled:true}).planDue(),/db/);
});
