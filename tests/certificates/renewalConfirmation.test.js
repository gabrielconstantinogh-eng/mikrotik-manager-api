const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRenewalConfirmation}=require('../../src/modules/certificates/renewalConfirmation');
const row={reservation_id:'1',renewal_id:'2',equipment_id:'3',host:'10.10.0.4',username:'mkm-monitor',ciphertext:'aa',nonce:'bb'.repeat(12),auth_tag:'cc'.repeat(16),previous_certificate_id:'4',new_certificate_id:'5',previous_fingerprint:'a'.repeat(64),fingerprint:'b'.repeat(64),snapshot:'c'.repeat(64)};
function fixture({response='confirmed',candidate=row,changed=false,fail=false,cpu='7',times=[1000,1001]}={}){
    const calls=[];let reads=0;
    const pool={query:async(sql,args)=>{
        calls.push({sql,args});
        if(sql.includes('verify_candidate'))return {rows:[{result:changed&&reads++>0?{...candidate,snapshot:'d'.repeat(64)}:candidate}]};
        return {rows:[{result:response}]};
    }};
    const service=createRenewalConfirmation(pool,{enabled:true,now:()=>times.shift(),decrypt:v=>{assert.equal(v.nonce.length,12);return 'secret';},createClient:c=>{
        assert.equal(c.transport,'isolated');assert.equal(c.equipmentId,'3');assert.equal(c.port,8443);
        async function check(){assert.deepEqual(await c.getCertificateFingerprints(),[row.fingerprint]);if(fail)throw Error('TLS mismatch');}
        return {getIdentity:async()=>{await check();return {name:'lab'};},getResources:async()=>{await check();return {'cpu-load':cpu};}};
    }});
    return {calls,service};
}
test('Confirmacao opt-in nao consulta banco quando desabilitada',async()=>{
    assert.deepEqual(await createRenewalConfirmation({query:async()=>{throw Error('unexpected');}}).confirm('1','2'),{status:'disabled'});
});
test('Confirma somente fingerprint novo em duas requisicoes e envia snapshot sem senha',async()=>{
    const {calls,service}=fixture();assert.deepEqual(await service.confirm('1','2'),{status:'confirmed'});
    assert.equal(calls.length,4);assert.match(calls[3].sql,/mkm_renewal_confirm/);
    assert.deepEqual(calls[3].args,['1','2',row.snapshot,row.fingerprint,'1970-01-01T00:00:01.000Z']);
});
test('Falha TLS, alteracao de snapshot, CPU invalida e observacao antiga nao confirmam',async()=>{
    for(const options of [{fail:true},{changed:true},{cpu:'101'},{times:[1000,32000]}]){
        const {calls,service}=fixture(options);assert.deepEqual(await service.confirm('1','2'),{status:'verification_failed'});
        assert.ok(calls.every(c=>!c.sql.includes('mkm_renewal_confirm(')));
    }
});
test('Candidato ausente, ID divergente e recusa transacional falham fechados',async()=>{
    assert.deepEqual(await fixture({candidate:null}).service.confirm('1','2'),{status:'not_ready'});
    await assert.rejects(fixture({candidate:{...row,reservation_id:'9'}}).service.confirm('1','2'),/INVALID_RENEWAL_CANDIDATE/);
    assert.deepEqual(await fixture({response:'ineligible'}).service.confirm('1','2'),{status:'ineligible'});
    assert.deepEqual(await fixture({response:'already_confirmed'}).service.confirm('1','2'),{status:'already_confirmed'});
    await assert.rejects(fixture({response:'unknown'}).service.confirm('1','2'),/INVALID_RENEWAL_CONFIRMATION_RESULT/);
});

test('verification diagnostics expose fixed phases, never exception text',async()=>{
 for(const phase of ['DECRYPT','TLS_IDENTITY','TLS_RESOURCES']){
  const messages=[];
  const calls=[];
  const pool={query:async(sql)=>{calls.push(sql);return {rows:[{result:row}]};}};
  const service=createRenewalConfirmation(pool,{enabled:true,profile:'lab',
   onDiagnostic:code=>messages.push(code),
   decrypt:()=>{if(phase==='DECRYPT')throw Error('private credential');return 'secret';},
   createClient:()=>({
    getIdentity:async()=>{if(phase==='TLS_IDENTITY')throw Error('private response');return {name:'lab'};},
    getResources:async()=>{throw Error('private resources');}
   })
  });
  assert.deepEqual(await service.confirm('1','2'),{status:'verification_failed'});
  assert.deepEqual(messages,[phase]);
  assert.ok(calls.every(sql=>!sql.includes('mkm_renewal_confirm(')));
 }
});
