const {test}=require('node:test');
const assert=require('node:assert/strict');
const Fastify=require('fastify');
const rateLimit=require('@fastify/rate-limit');
const {issueToken,hashToken}=require('../../src/modules/provisioning/provisioningValidation');
const {bootstrapConfig,generateRouterScript}=require('../../src/modules/bootstrap/routerScript');
const {createBootstrapService,createProofService}=require('../../src/modules/bootstrap/bootstrapService');
const routes=require('../../src/modules/bootstrap/bootstrapRoutes');
const hub=Buffer.alloc(32,1).toString('base64'),peer=Buffer.alloc(32,2).toString('base64');
const config=bootstrapConfig({MKM_BOOTSTRAP_HTTPS_ORIGIN:'https://example.org',
    MKM_BOOTSTRAP_HUB_ENDPOINT:'192.0.2.20',MKM_BOOTSTRAP_HUB_PUBLIC_KEY:hub});
const reservation={id:'42',address:'10.10.0.4',activation_token:issueToken().token,name:'"; /system reboot'};
const proofToken=issueToken().token;
const claim={id:reservation.id,token:reservation.activation_token,proofToken,publicKey:peer};

test('Gerador restringe parâmetros, HTTPS validado, rota /32 e proteção da configuração existente',()=>{
    const script=generateRouterScript(reservation,config,proofToken);
    for(const fragment of ['check-certificate=yes','http-max-redirect-count=0',
        'disabled=yes','dst-address=10.10.0.1/32','allowed-address=10.10.0.1/32',
        'endpoint-port=51821','src-address=$mkHost','out-interface=!wg-mkm',
        'conflito de rede','tunnel_proven','nao sobrescrever'])assert.ok(script.includes(fragment),fragment);
    assert.ok(!script.includes(reservation.name));
    assert.ok(!script.includes('/system reboot'));
    assert.ok(!script.includes('/ip service'));
    assert.ok(!script.includes('/certificate'));
    assert.ok(!script.includes('check-certificate=no'));
    assert.ok(!script.includes('/ip firewall nat'));
    assert.ok(script.indexOf('chain=input action=accept')<script.indexOf('/interface wireguard enable'));
    for(const origin of ['http://example.org','https://example.org/a','https://user@example.org','https://example.org";','https://localhost'])
        assert.throws(()=>generateRouterScript(reservation,{...config,origin},proofToken));
    assert.throws(()=>generateRouterScript({...reservation,address:'10.10.0.3'},config,proofToken));
    assert.throws(()=>generateRouterScript(reservation,config,reservation.activation_token));
});

function fixture({deny=false,fail=false}={}){
    const calls=[];
    const row={id:'42',address:'10.10.0.4'};
    const client={query:async(sql,args)=>{
        calls.push({sql,args});
        if(sql.startsWith('UPDATE provisioning_reservations'))return {rows:deny?[]:[row]};
        if(sql.startsWith('INSERT INTO provisioning_bootstrap_sessions')&&fail)throw Error('db failure');
        if(sql.startsWith('UPDATE provisioning_bootstrap_sessions'))return {rowCount:1};
        return {rows:[],rowCount:0};
    },release(){}};
    return {calls,service:createBootstrapService({connect:async()=>client,query:client.query},config)};
}
test('Claim consome token, cria intenção e sessão na mesma transação sem persistir segredos em claro',async()=>{
    const f=fixture();
    assert.deepEqual(await f.service.claim(claim),{status:'claimed',id:'42',address:'10.10.0.4'});
    assert.deepEqual(f.calls.find(c=>c.sql.startsWith('UPDATE provisioning_reservations')).args,['42',hashToken(claim.token),peer]);
    assert.deepEqual(f.calls.find(c=>c.sql.startsWith('INSERT INTO provisioning_bootstrap_sessions')).args,['42',hashToken(proofToken)]);
    assert.equal(f.calls.at(-1).sql,'COMMIT');
    assert.ok(!JSON.stringify(f.calls).includes(claim.token));
    assert.ok(!JSON.stringify(f.calls).includes(proofToken));
});
test('Claim recusa replay, chave do hub, tokens iguais e desfaz falha intermediária',async()=>{
    for(const options of [{deny:true},{fail:true}]){
        const f=fixture(options);await assert.rejects(f.service.claim(claim));
        assert.equal(f.calls.at(-1).sql,'ROLLBACK');
    }
    const f=fixture();
    await assert.rejects(f.service.claim({...claim,publicKey:hub}),{code:'BOOTSTRAP_DENIED'});
    await assert.rejects(f.service.claim({...claim,proofToken:claim.token}),{code:'BOOTSTRAP_DENIED'});
    assert.equal(f.calls.length,0);
});
test('Abort altera somente estado desejado e registra auditoria',async()=>{
    const f=fixture();
    assert.equal(await f.service.abort('42','1'),true);
    assert.ok(f.calls.some(c=>c.sql.includes("desired_state='absent'")));
    assert.ok(f.calls.some(c=>c.sql.includes('provisioning.bootstrap_aborted')));
    assert.equal(f.calls.at(-1).sql,'COMMIT');
});
test('Prova usa endereço real, hash e função SQL restrita; nega origem fora do pool',async()=>{
    const calls=[];
    const prove=createProofService({query:async(sql,args)=>{
        calls.push({sql,args});return {rows:[{proven:args[1]==='10.10.0.4'}]};
    }});
    assert.deepEqual(await prove({id:'42',proofToken},'10.10.0.4'),{status:'tunnel_proven'});
    assert.deepEqual(calls[0].args,['42','10.10.0.4',hashToken(proofToken)]);
    await assert.rejects(prove({id:'42',proofToken},'10.10.0.5'),{code:'BOOTSTRAP_DENIED'});
    await assert.rejects(prove({id:'42',proofToken},'127.0.0.1'),{code:'BOOTSTRAP_DENIED'});
    assert.equal(calls.length,2);
});
test('Rotas de operador exigem sessão e allowlist; claim usa token e não retorna segredo',async t=>{
    const app=Fastify();t.after(()=>app.close());
    await app.register(rateLimit,{global:false});
    app.decorate('authenticate',async(req,reply)=>{
        if(!req.headers.authorization)return reply.code(401).send({error:'unauthorized'});
        req.user={sub:req.headers.authorization.slice(7)};
    });
    let claims=0;
    await app.register(routes,{config,operatorIds:'1',provisioning:{reserve:async()=>reservation},
        service:{claim:async()=>{claims++;return {status:'claimed',id:'42',address:'10.10.0.4'};},
            status:async()=>({status:'peer_installed'}),abort:async()=>true}});
    const request=(method,url,payload,user)=>app.inject({method,url,payload,headers:user?{authorization:'Bearer '+user}:{}});
    assert.equal((await request('POST','/provisioning/bootstrap/scripts',{name:'Lab'})).statusCode,401);
    assert.equal((await request('POST','/provisioning/bootstrap/scripts',{name:'Lab'},'2')).statusCode,403);
    const generated=await request('POST','/provisioning/bootstrap/scripts',{name:'Lab'},'1');
    assert.equal(generated.statusCode,201);
    assert.equal(generated.headers['cache-control'],'no-store');
    assert.equal(generated.json().activation_token,undefined);
    assert.ok(generated.json().script.includes(reservation.activation_token));
    const accepted=await request('POST','/provisioning/bootstrap/claim',claim);
    assert.equal(accepted.statusCode,201);
    assert.ok(!accepted.body.includes(proofToken));
    assert.equal(claims,1);
    assert.equal((await request('GET','/provisioning/bootstrap/42',undefined,'1')).json().status,'peer_installed');
    assert.equal((await request('POST','/provisioning/bootstrap/42/abort',undefined,'1')).json().status,'aborted');
});
test('Listener de prova ignora cabeçalhos de origem e não oferece rotas públicas de claim',async t=>{
    const app=Fastify({trustProxy:false});t.after(()=>app.close());
    let source;
    await app.register(routes.proofRoutes,{prove:async(body,ip)=>{source=ip;return {status:'tunnel_proven'};}});
    const response=await app.inject({method:'POST',url:'/proof',payload:{id:'42',proofToken},
        remoteAddress:'10.10.0.5',headers:{'x-forwarded-for':'10.10.0.4'}});
    assert.equal(response.statusCode,200);
    assert.equal(source,'10.10.0.5');
    assert.equal((await app.inject({method:'POST',url:'/provisioning/bootstrap/claim',payload:claim})).statusCode,404);
});


test('Listener de prova encerra mesmo com conexão HTTP incompleta',async t=>{
    const net=require('node:net');
    const {once}=require('node:events');
    const {createProofApp}=require('../../src/modules/bootstrap/bootstrapProofApp');
    const app=await createProofApp({prove:async()=>({status:'tunnel_proven'})});
    await app.listen({host:'127.0.0.1',port:0});
    const accepted=once(app.server,'connection');
    const socket=net.connect(app.server.address().port,'127.0.0.1');
    socket.on('error',()=>{});
    t.after(()=>{socket.destroy();});
    await once(socket,'connect');
    await accepted;
    socket.write('POST /proof HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n');
    let timer;
    try{
        await Promise.race([app.close(),new Promise((_,reject)=>{
            timer=setTimeout(()=>reject(Error('Listener não encerrou em 2s')),2000);
        })]);
    }finally{clearTimeout(timer);socket.destroy();}
});
