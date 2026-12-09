const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {processRenewalJobs}=require('../../src/modules/certificates/renewalIssuance');
const {createRenewalDelivery}=require('../../src/modules/certificates/renewalDelivery');
const {renewalHash}=require('../../src/modules/certificates/renewalRequests');
const der=Buffer.alloc(90,3),csr='-----BEGIN CERTIFICATE REQUEST-----\n'+der.toString('base64').match(/.{1,64}/g).join('\n')+'\n-----END CERTIFICATE REQUEST-----\n';
const job={renewal_id:'1',reservation_id:'2',address:'10.10.0.4',csr,csr_hash:createHash('sha256').update(der).digest('hex')};
const cert={csrHash:job.csr_hash,spkiHash:'a'.repeat(64),fingerprint:'b'.repeat(64),serial:'01',certificate:'-----BEGIN CERTIFICATE-----\n'+'A'.repeat(100)+'\n-----END CERTIFICATE-----\n',notBefore:'2026-12-09T00:00:00Z',notAfter:'2027-03-09T00:00:00Z'};
const token=Buffer.alloc(32,7).toString('base64url'),body={reservationId:'2',renewalId:'1',token};
test('Emissão desabilitada por padrão não consulta fila nem assina',async()=>{
    const out=await processRenewalJobs({query:async()=>{throw Error('unexpected');}},null);
    assert.equal(out.disabled,true);assert.equal(out.issued,0);
});
test('Emissão usa CSR e destino da fila e envia certificado e vínculo em uma operação SQL',async()=>{
    const calls=[];
    const pool={query:async(sql,args)=>{calls.push({sql,args});return calls.length===1?{rows:[job]}:{rows:[{result:'issued'}]};}};
    const signer={sign:async(pem,host)=>{assert.equal(pem,csr);assert.equal(host,job.address);return cert;}};
    assert.equal((await processRenewalJobs(pool,signer,{enabled:true})).issued,1);
    assert.match(calls[1].sql,/mkm_renewal_store/);
    assert.deepEqual(calls[1].args,['1','2',job.address,cert.csrHash,cert.spkiHash,cert.fingerprint,cert.serial,cert.certificate,cert.notBefore,cert.notAfter]);
});
test('Reenvio confirmado pelo banco não conta nova emissão e falha de assinatura não persiste',async()=>{
    let calls=0;const pool={query:async(sql)=>++calls===1?{rows:[job]}:{rows:[{result:sql.includes('mkm_renewal_failure')?'retry':'already_issued'}]}};
    assert.equal((await processRenewalJobs(pool,{sign:async()=>cert},{enabled:true})).already_issued,1);
    calls=0;assert.equal((await processRenewalJobs(pool,{sign:async()=>{throw Error('sign');}},{enabled:true})).sign_failed,1);
    assert.equal(calls,2);
});
test('Hash divergente, lista duplicada e falha de persistência não viram sucesso',async()=>{
    let calls=0;const pool={query:async()=>{if(++calls===1)return {rows:[job]};throw Error('db');}};
    await assert.rejects(processRenewalJobs(pool,{sign:async()=>({...cert,csrHash:'c'.repeat(64)})},{enabled:true}),/RENEWAL_SIGNER_MISMATCH/);
    assert.equal(calls,1);calls=0;
    await assert.rejects(processRenewalJobs(pool,{sign:async()=>cert},{enabled:true}),/db/);
    await assert.rejects(processRenewalJobs({query:async()=>({rows:[job,job]})},{sign:async()=>{throw Error('unexpected');}},{enabled:true}),/INVALID_RENEWAL_JOBS/);
});
test('Entrega limita resposta ao job autenticado e não transmite token ao SQL',async()=>{
    let data={status:'pending',id:'1'};const calls=[];
    const pool={query:async(sql,args)=>{calls.push(args);return {rows:[{result:data}]};}};
    const service=createRenewalDelivery(pool,{enabled:true});
    await assert.rejects(createRenewalDelivery(pool).poll(body,job.address),{code:'RENEWAL_DENIED'});
    await assert.rejects(service.poll({...body,source:job.address},job.address),{code:'RENEWAL_DENIED'});
    await assert.rejects(service.poll(body,'127.0.0.1'),{code:'RENEWAL_DENIED'});
    assert.equal(calls.length,0);
    assert.deepEqual(await service.poll(body,job.address),data);
    data={status:'certificate_ready',id:'1',certificate:cert.certificate,fingerprint:cert.fingerprint,secret:'never'};
    assert.deepEqual(await service.poll(body,job.address),{status:data.status,id:'1',certificate:cert.certificate,fingerprint:cert.fingerprint});
    assert.deepEqual(calls[0],['2',job.address,renewalHash(token),'1']);
    data={...data,id:'3'};await assert.rejects(service.poll(body,job.address),/INVALID_RENEWAL_RESULT/);
    data=null;await assert.rejects(service.poll(body,job.address),{code:'RENEWAL_DENIED'});
});

test('Falhas permanentes e temporárias usam códigos fechados sem mensagem ou segredo',async()=>{
    const calls=[];
    const pool={query:async(sql,args)=>{calls.push({sql,args});return calls.length===1?{rows:[job]}:{rows:[{result:'rejected'}]};}};
    await processRenewalJobs(pool,{sign:async()=>{throw Object.assign(Error('segredo'),{code:'INVALID_CSR_SIGNATURE'});}},{enabled:true});
    assert.deepEqual(calls[1].args,['1','2',job.csr_hash,'CSR_INVALID']);
    calls.length=0;
    await processRenewalJobs(pool,{sign:async()=>{throw Object.assign(Error('segredo'),{code:'arbitrary'});}},{enabled:true});
    assert.deepEqual(calls[1].args,['1','2',job.csr_hash,'SIGNER_FAILURE']);
});
test('Reuso de chave e conflito de persistência não voltam imediatamente à fila',async()=>{
    for(const [outcome,code] of [['key_or_csr_reused','KEY_REUSED'],['conflict','STORE_CONFLICT'],['invalid','STORE_INVALID']]){
        const calls=[];const pool={query:async(sql,args)=>{calls.push({sql,args});return calls.length===1?{rows:[job]}:{rows:[{result:calls.length===2?outcome:'retry'}]};}};
        await processRenewalJobs(pool,{sign:async()=>cert},{enabled:true});
        assert.deepEqual(calls[2].args,['1','2',job.csr_hash,code]);
    }
});
test('Polling rejeitado não entrega material e preserva somente ID e estado',async()=>{
    const pool={query:async()=>({rows:[{result:{status:'rejected',id:'1',secret:'never'}}]})};
    assert.deepEqual(await createRenewalDelivery(pool,{enabled:true}).poll(body,job.address),{status:'rejected',id:'1'});
});
