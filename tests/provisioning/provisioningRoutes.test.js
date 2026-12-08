const {test}=require('node:test');
const assert=require('node:assert/strict');
const Fastify=require('fastify');
const rateLimit=require('@fastify/rate-limit');
const provisioningRoutes=require('../../src/modules/provisioning/provisioningRoutes');
const {ProvisioningError}=require('../../src/modules/provisioning/provisioningValidation');

async function setup(t, operatorIds='42') {
    const app=Fastify();
    t.after(()=>app.close());
    app.decorate('authenticate',async(request,reply)=>{
        if (!request.headers.authorization) return reply.code(401).send({error:'Sessão inválida.'});
        request.user={sub:request.headers.authorization.slice(7)};
    });
    await app.register(rateLimit,{global:false});
    const service={
        reserve:t.mock.fn(async()=>({id:'1',address:'10.10.0.4',activation_token:'one-time'})),
        list:t.mock.fn(async()=>({items:[],pagination:{limit:50,offset:0,has_more:false}})),
        get:t.mock.fn(async id=>id==='1'?{id}:null),
        cancel:t.mock.fn(async()=>{throw new ProvisioningError(409,'PROVISIONING_NOT_CANCELLABLE','Reserva não cancelável.');})
    };
    await app.register(provisioningRoutes,{service,operatorIds});
    await app.ready();
    const request=(method,url,user,payload)=>app.inject({
        method,url,headers:user?{authorization:'Bearer '+user}:{},...(payload?{payload}:{})
    });
    return {request,service};
}

test('Rotas de reserva exigem sessão e operador explicitamente autorizado',async t=>{
    const {request,service}=await setup(t);
    assert.equal((await request('POST','/provisioning/reservations',null,{name:'Lab'})).statusCode,401);
    assert.equal((await request('POST','/provisioning/reservations','99',{name:'Lab'})).statusCode,403);
    assert.equal(service.reserve.mock.callCount(),0);
    const result=await request('POST','/provisioning/reservations','42',{name:'Lab'});
    assert.equal(result.statusCode,201);
    assert.equal(result.headers['cache-control'],'no-store');
    assert.equal(result.json().activation_token,'one-time');
    assert.equal(service.reserve.mock.calls[0].arguments[1].userId,'42');
});

test('Leitura paginada, inexistente, conflito e ausência de endpoint público',async t=>{
    const {request,service}=await setup(t);
    assert.equal((await request('GET','/provisioning/reservations','42')).statusCode,200);
    assert.equal((await request('GET','/provisioning/reservations/99','42')).statusCode,404);
    assert.equal((await request('DELETE','/provisioning/reservations/1','42')).statusCode,409);
    assert.equal((await request('POST','/provisioning/activate',null,{token:'x'})).statusCode,404);
    assert.equal((await request('GET','/provisioning/reservations?limit=101','42')).statusCode,400);
    assert.equal(service.list.mock.callCount(),1);
});

test('Allowlist vazia nega acesso mesmo com sessão válida',async t=>{
    const {request,service}=await setup(t,'');
    assert.equal((await request('GET','/provisioning/reservations','42')).statusCode,403);
    assert.equal(service.list.mock.callCount(),0);
});
