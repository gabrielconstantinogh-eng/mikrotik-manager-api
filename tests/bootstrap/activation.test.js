const {test}=require('node:test');
const assert=require('node:assert/strict');
const Fastify=require('fastify');
const rateLimit=require('@fastify/rate-limit');
const {createActivationService}=require('../../src/modules/bootstrap/activationService');
const {parseRequest}=require('../../src/integrations/routeros/monitorTunnel');
const {createAuthorization}=require('../../src/modules/wireguard/monitorBroker');
const routes=require('../../src/modules/bootstrap/bootstrapRoutes');
const {bootstrapConfig}=require('../../src/modules/bootstrap/routerScript');
function fixture({ready=true,changed=false,identity={name:'lab'},resources={'cpu-load':'7','uptime':'1h'},error,failStore=false,profile='lab',locked=true}={}){
    const calls=[],fingerprint='a'.repeat(64);
    const row={name:'reserved',description:'lab',host:profile==='primary'?'10.11.0.4':'10.10.0.4',username:'mkm-monitor',
        password_ciphertext:Buffer.alloc(43,1),password_nonce:Buffer.alloc(12,2),password_auth_tag:Buffer.alloc(16,3),
        certificate_id:'8',fingerprint_sha256:fingerprint};
    let inTx=false,committed=null,receipt=null,probes=0;
    const query=async(sql,args)=>{
        calls.push({sql,args});
        if(sql.startsWith('SELECT a.reservation_id'))return {rows:(inTx?receipt||committed:committed)?[inTx?receipt||committed:committed]:[]};
        if(sql.startsWith('SELECT r.name'))return {rows:ready?[inTx&&changed?{...row,fingerprint_sha256:'b'.repeat(64)}:row]:[]};
        if(sql.includes('mkm_activation_lock_candidate')){assert.equal(inTx,true);return {rows:[{locked}]};}
        if(sql.startsWith('BEGIN'))inTx=true;
        if(sql.startsWith('INSERT INTO equipments'))return {rows:[{id:'99'}]};
        if(sql.startsWith('INSERT INTO provisioning_activations'))receipt={reservation_id:args[0],equipment_id:args[1],identity:args[3],first_collected_at:args[4],activated_at:args[4]};
        if(sql==='COMMIT'){committed=receipt;inTx=false;}
        if(sql==='ROLLBACK'){receipt=null;inTx=false;}
        return {rows:[]};
    };
    const service=createActivationService({query,connect:async()=>({query,release(){}})},{
        profile,
        decrypt:encrypted=>{assert.deepEqual(encrypted.ciphertext,row.password_ciphertext);return 'secret';},
        createClient:credentials=>{
            assert.equal(credentials.transport,'isolated');assert.equal(credentials.activation,true);
            assert.equal(credentials.equipmentId,'42');assert.equal(credentials.password,'secret');
            return {getIdentity:async()=>{
                probes++;assert.equal(inTx,false);
                assert.deepEqual(await credentials.getCertificateFingerprints(),[fingerprint]);
                if(error)throw error;return identity;
            },getResources:async()=>{assert.equal(inTx,false);return resources;}};
        },storeMetrics:async(client,id,metrics,at)=>{
            assert.equal(inTx,true);assert.equal(id,'99');assert.ok(metrics.some(m=>m.type==='cpu_load'&&m.value===7));
            calls.push({sql:'storeMetrics',args:[id,at]});
            if(failStore)throw Error('metric storage failed');
            return 2;
        }
    });
    return {service,calls,probes:()=>probes};
}
test('Ativação verifica identidade e CPU antes da transação; persiste vínculo, credencial, métrica e auditoria juntos',async()=>{
    const f=fixture();
    const result=await f.service.activate('42','1');
    assert.equal(result.status,'active');assert.equal(result.equipment_id,'99');
    assert.equal(result.identity,'lab');
    assert.equal(f.calls.at(-1).sql,'COMMIT');
    assert.ok(f.calls.some(x=>x.sql.includes('FOR SHARE OF r,k,j,c,w,p')));
    assert.ok(f.calls.some(x=>x.sql.includes('DELETE FROM provisioning_bootstrap_credentials')));
    assert.ok(f.calls.some(x=>x.sql.includes('provisioning.activated')));
    assert.ok(!JSON.stringify(f.calls).includes('secret'));
    assert.deepEqual(await f.service.activate('42','1'),result);
    assert.equal(f.probes(),1);
});
test('Recusa reserva não pronta, identidade inválida, métrica ausente ou autenticação falha sem cadastrar',async()=>{
    for(const [options,code] of [[{ready:false},'ACTIVATION_NOT_READY'],[{identity:[]},'ACTIVATION_VERIFICATION_FAILED'],
        [{resources:{'cpu-load':true}},'ACTIVATION_VERIFICATION_FAILED'],[{resources:{'cpu-load':'101'}},'ACTIVATION_VERIFICATION_FAILED'],
        [{error:Object.assign(Error(),{code:'AUTH_ERROR'})},'AUTH_ERROR']]){
        const f=fixture(options);
        await assert.rejects(f.service.activate('42','1'),{code});
        assert.ok(!f.calls.some(x=>x.sql.startsWith('INSERT INTO equipments')));
    }
});
test('Mudança de certificado ou falha de métrica reverte a ativação',async()=>{
    const a=fixture({changed:true});
    await assert.rejects(a.service.activate('42','1'),{code:'ACTIVATION_CHANGED'});
    assert.equal(a.calls.at(-1).sql,'ROLLBACK');
    assert.ok(!a.calls.some(x=>x.sql.startsWith('INSERT INTO equipments')));
    const b=fixture({failStore:true});
    await assert.rejects(b.service.activate('42','1'),/metric storage failed/);
    assert.equal(b.calls.at(-1).sql,'ROLLBACK');
    assert.ok(!b.calls.some(x=>x.sql.includes('DELETE FROM provisioning_bootstrap_credentials')));
});
test('Solicitações concorrentes da mesma reserva compartilham uma verificação',async()=>{
    const f=fixture();
    const result=await Promise.all([f.service.activate('42','1'),f.service.activate('42','1')]);
    assert.deepEqual(result[0],result[1]);assert.equal(f.probes(),1);
    assert.equal(f.calls.filter(x=>x.sql.startsWith('INSERT INTO equipments')).length,1);
});
test('Canal de pré-ativação distingue reserva de equipamento e exige habilitação explícita',async()=>{
    const target=parseRequest('MKMA1 42 10.10.0.4\n');
    assert.deepEqual(target,{id:'42',host:'10.10.0.4',activation:true});
    for(const line of ['MKMA1 42 10.10.0.4 22\n','MKMA1 42 127.0.0.1\n','MKMA1 0 10.10.0.4\n'])assert.throws(()=>parseRequest(line));
    let count=0;
    const pool={query:async(sql,args)=>{
        count++;assert.match(sql,/mkm_activation_transport_allowed/);assert.deepEqual(args,['42','10.10.0.4']);
        return {rows:[{allowed:count===1}]};
    }};
    assert.equal(await createAuthorization(pool)(target),false);
    assert.equal(count,0);
    const authorize=createAuthorization(pool,{activationEnabled:true});
    assert.equal(await authorize(target),true);assert.equal(await authorize(target),false);
});
test('Rota de ativação exige sessão e operador, flag explícita, e não aceita destino fornecido pelo cliente',async t=>{
    const config=bootstrapConfig({MKM_BOOTSTRAP_HTTPS_ORIGIN:'https://example.org',
        MKM_BOOTSTRAP_HUB_ENDPOINT:'192.0.2.20',MKM_BOOTSTRAP_HUB_PUBLIC_KEY:Buffer.alloc(32,1).toString('base64')});
    let calls=0;
    const build=async enabled=>{
        const app=Fastify();t.after(()=>app.close());
        await app.register(rateLimit,{global:false});
        app.decorate('authenticate',async(req,reply)=>{
            if(!req.headers.authorization)return reply.code(401).send({error:'unauthorized'});
            req.user={sub:req.headers.authorization.slice(7)};
        });
        await app.register(routes,{config,operatorIds:'1',activationEnabled:enabled,
            activationService:{activate:async(id,actor)=>{calls++;assert.equal(id,'42');assert.equal(actor,'1');return {status:'active',equipment_id:'99'};}}});
        return app;
    };
    const disabled=await build(false),app=await build(true);
    const ask=(server,user,payload)=>server.inject({method:'POST',url:'/provisioning/bootstrap/42/activate',headers:user?{authorization:'Bearer '+user}:{},payload});
    assert.equal((await ask(disabled,'1')).statusCode,404);
    assert.equal((await ask(app)).statusCode,401);
    assert.equal((await ask(app,'2')).statusCode,403);
    assert.equal((await ask(app,'1',{host:'127.0.0.1',port:22})).statusCode,400);
    const ok=await ask(app,'1');
    assert.equal(ok.statusCode,200);assert.equal(ok.json().equipment_id,'99');assert.equal(ok.headers['cache-control'],'no-store');
    assert.equal(calls,1);
});

test('Primary locks via restricted function before rechecking candidate; no direct SHARE',async()=>{
    const f=fixture({profile:'primary'});
    assert.equal((await f.service.activate('42','1')).status,'active');
    const lock=f.calls.findIndex(x=>x.sql.includes('mkm_activation_lock_candidate'));
    assert.ok(lock>0);
    assert.deepEqual(f.calls[lock].args,['42']);
    assert.match(f.calls[lock+1].sql,/^SELECT r.name/);
    assert.ok(!f.calls.some(x=>x.sql.includes('FOR SHARE OF')));
    for(const options of [{locked:false},{changed:true}]){
        const g=fixture({profile:'primary',...options});
        await assert.rejects(g.service.activate('42','1'),{code:'ACTIVATION_CHANGED'});
        assert.equal(g.calls.at(-1).sql,'ROLLBACK');
        assert.ok(!g.calls.some(x=>x.sql.startsWith('INSERT INTO equipments')));
    }
});
