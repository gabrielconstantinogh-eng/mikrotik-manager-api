const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {hashToken}=require('../../src/modules/provisioning/provisioningValidation');
const {renewalHash,issueRenewalCredential,createRenewalRequests}=require('../../src/modules/certificates/renewalRequests');
const token=Buffer.alloc(32,7).toString('base64url');
const body={reservationId:'1',token};
const source='10.10.0.4';
const der=Buffer.alloc(90,1);
const csr='-----BEGIN CERTIFICATE REQUEST-----\n'+der.toString('base64').match(/.{1,64}/g).join('\n')+'\n-----END CERTIFICATE REQUEST-----\n';
test('Credencial nova tem 256 bits e hash separado do bootstrap',()=>{
    const a=issueRenewalCredential(),b=issueRenewalCredential();
    assert.notEqual(a.token,b.token);assert.equal(Buffer.from(a.token,'base64url').length,32);
    assert.deepEqual(a.hash,renewalHash(a.token));assert.notDeepEqual(a.hash,hashToken(a.token));
});
test('Flag desligada, fonte inválida e campos extras não consultam banco',async()=>{
    const pool={query:async()=>{throw Error('unexpected');}};
    await assert.rejects(createRenewalRequests(pool).discover(body,source),{code:'RENEWAL_DENIED'});
    const service=createRenewalRequests(pool,{enabled:true});
    for(const [b,s] of [[body,'127.0.0.1'],[{...body,source},source],[{...body,token:'x'},source]])
        await assert.rejects(service.discover(b,s),{code:'RENEWAL_DENIED'});
    await assert.rejects(service.submit({...body,renewalId:'2',csr:'bad'},source),{code:'INVALID_CSR'});
});
test('Descoberta e envio usam hash, IP real, CSR canônica e resposta limitada',async()=>{
    const calls=[];const pool={query:async(sql,args)=>{calls.push(args);return {rows:[{result:{status:args[3]?'pending':'csr_required',id:'2',secret:'never'}}]};}};
    const service=createRenewalRequests(pool,{enabled:true});
    assert.deepEqual(await service.discover(body,source),{status:'csr_required',id:'2'});
    assert.deepEqual(await service.submit({...body,renewalId:'2',csr},source),{status:'pending',id:'2'});
    assert.deepEqual(calls[0],['1',source,renewalHash(token),null,null,null]);
    assert.deepEqual(calls[1],['1',source,renewalHash(token),'2',csr,createHash('sha256').update(der).digest('hex')]);
    assert.ok(!JSON.stringify(calls).includes(token));
});
test('Negativa, conflito e indisponibilidade do banco falham fechados',async()=>{
    let data=null;const service=createRenewalRequests({query:async()=>({rows:[{result:data}]})},{enabled:true});
    await assert.rejects(service.discover(body,source),{code:'RENEWAL_DENIED'});
    data={status:'idle'};assert.deepEqual(await service.discover(body,source),{status:'idle'});
    data={status:'csr_conflict'};await assert.rejects(service.submit({...body,renewalId:'2',csr},source),{code:'CSR_CONFLICT'});
    data={status:'pending',id:'3'};await assert.rejects(service.submit({...body,renewalId:'2',csr},source),/INVALID_RENEWAL_RESULT/);
    await assert.rejects(createRenewalRequests({query:async()=>{throw Error('db');}},{enabled:true}).discover(body,source),/db/);
});
