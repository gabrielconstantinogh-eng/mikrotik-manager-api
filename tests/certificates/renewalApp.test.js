const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRenewalApp}=require('../../src/modules/certificates/renewalApp');
const {renewalHash}=require('../../src/modules/certificates/renewalRequests');
const token=Buffer.alloc(32,7).toString('base64url');
const base={reservationId:'1',token};
const pem='-----BEGIN CERTIFICATE REQUEST-----\n'+Buffer.alloc(90,3).toString('base64').match(/.{1,64}/g).join('\n')+'\n-----END CERTIFICATE REQUEST-----\n';
const cert='-----BEGIN CERTIFICATE-----\n'+'A'.repeat(100)+'\n-----END CERTIFICATE-----\n';
async function fixture(t,query,options={}){
    const app=await createRenewalApp({pool:{query},enabled:true,...options});
    t.after(()=>app.close());
    return (url,payload,opts={})=>app.inject({method:'POST',url,payload,remoteAddress:'10.10.0.4',...opts});
}
test('Rotas desabilitadas por padrao e fora do protocolo retornam 404',async t=>{
    const post=await fixture(t,async()=>{throw Error('unexpected');},{enabled:false});
    const r=await post('/renewal/discover',base);assert.equal(r.statusCode,404);assert.equal(r.headers['cache-control'],'no-store');
});
test('Discovery, CSR e polling usam IP real, hash e respostas restritas',async t=>{
    const calls=[];
    const post=await fixture(t,async(sql,args)=>{calls.push({sql,args});return {rows:[{result:
        calls.length===1?{status:'csr_required',id:'9'}:calls.length===2?{status:'pending',id:'9'}:
        {status:'certificate_ready',id:'9',certificate:cert,fingerprint:'a'.repeat(64),extra:'hidden'}}]};});
    const a=await post('/renewal/discover',base,{headers:{'x-forwarded-for':'10.10.0.99'}});
    assert.deepEqual(a.json(),{status:'csr_required',id:'9'});
    const b=await post('/renewal/csr',{...base,renewalId:'9',csr:pem});assert.equal(b.statusCode,200);
    const c=await post('/renewal/poll',{...base,renewalId:'9'});assert.deepEqual(c.json(),{status:'certificate_ready',id:'9',certificate:cert,fingerprint:'a'.repeat(64)});
    assert.equal(c.headers['cache-control'],'no-store');
    for(const call of calls){assert.equal(call.args[1],'10.10.0.4');assert.deepEqual(call.args[2],renewalHash(token));assert.ok(!JSON.stringify(call).includes(token));}
});
test('Origem externa, campos extras, corpo excessivo e protocolo alheio nao chegam ao banco',async t=>{
    let calls=0;const post=await fixture(t,async()=>{calls++;throw Error('unexpected');});
    assert.equal((await post('/renewal/discover',base,{remoteAddress:'127.0.0.1',headers:{'x-forwarded-for':'10.10.0.4'}})).statusCode,403);
    assert.equal((await post('/renewal/discover',{...base,source:'10.10.0.4'})).statusCode,403);
    assert.equal((await post('/renewal/discover',{...base,pad:'x'.repeat(2000)})).statusCode,413);
    assert.equal((await post('/provisioning/bootstrap/claim',base)).statusCode,404);
    assert.equal(calls,0);
});
test('Falha SQL nao expoe detalhes e limite por IP recusa excesso',async t=>{
    let calls=0;const post=await fixture(t,async()=>{calls++;throw Error('secret-db-value');},{maxPerMinute:2});
    const a=await post('/renewal/discover',base);assert.equal(a.statusCode,503);assert.deepEqual(a.json(),{error:'RENEWAL_UNAVAILABLE'});
    await post('/renewal/discover',base);
    const c=await post('/renewal/discover',base);assert.equal(c.statusCode,429);assert.equal(calls,2);
});
