const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,createHash}=require('node:crypto');
const Fastify=require('fastify');
const rateLimit=require('@fastify/rate-limit');
const {issueToken,hashToken}=require('../../src/modules/provisioning/provisioningValidation');
const {encryptPassword,decryptPassword}=require('../../src/shared/security/credentialEncryptionService');
const {newMonitorCredential,storeMonitorCredential,createDeliveryService,processCertificateJobs}=require('../../src/modules/bootstrap/certificateDelivery');
const {generateRouterScript,bootstrapConfig}=require('../../src/modules/bootstrap/routerScript');
const {createProvisioningService}=require('../../src/modules/provisioning/provisioningService');
const routes=require('../../src/modules/bootstrap/bootstrapRoutes');
const hub=Buffer.alloc(32,1).toString('base64');
const config=bootstrapConfig({MKM_BOOTSTRAP_HTTPS_ORIGIN:'https://example.org',
    MKM_BOOTSTRAP_HUB_ENDPOINT:'192.0.2.20',MKM_BOOTSTRAP_HUB_PUBLIC_KEY:hub,
    MKM_BOOTSTRAP_DELIVERY_ENABLED:'1'});
const reservation={id:'42',address:'10.10.0.4',activation_token:issueToken().token,name:'"; /system reboot'};
const proofToken=issueToken().token;
const digest='a'.repeat(64);
// Structurally canonical PEM for mocked SQL contract only. The runtime uses real PKCS#10.
const der=Buffer.alloc(96,1);
const csr='-----BEGIN CERTIFICATE REQUEST-----\n'+der.toString('base64').match(/.{1,64}/g).join('\n')+'\n-----END CERTIFICATE REQUEST-----\n';
const req={id:'42',proofToken,csr};
test('Script 6B exige segredo válido, recusa serviços ativos e mantém chave local',()=>{
    const password=issueToken().token;
    const script=generateRouterScript(reservation,config,proofToken,password);
    for(const part of ['create-certificate-request','key-passphrase=$mkKeyPass','certificate-request_key.pem',
        'fingerprint=$mkFingerprint and private-key=yes','trusted=no','/certificate import',
        '/file remove [find where name="certificate-request_key.pem"]',
        'policy=read,test,api,rest-api,!local','!write','!sensitive',
        'password=$mkPassword address=10.10.0.1/32','port=8443 tls-version=only-1.2',
        'in-interface=!wg-mkm protocol=tcp dst-port=8443','/rest-report','rest_reported',
        'servico web existente','certificado web preexistente','/ip service disable www-ssl',
        'Aguardando verificacao independente e ativacao'])assert.ok(script.includes(part),part);
    assert.ok(script.includes(password));
    assert.ok(script.indexOf('servico web existente')<script.indexOf('/interface wireguard add'));
    assert.ok(script.indexOf('fingerprint=$mkFingerprint')<script.indexOf('/ip service set www-ssl'));
    assert.ok(!script.includes('http-data=$mkKeyPass')&&!script.includes('/system reboot')&&!script.includes('check-certificate=no'));
    assert.throws(()=>generateRouterScript(reservation,config,proofToken,'unsafe";'));
    assert.throws(()=>generateRouterScript(reservation,config,proofToken));
    assert.ok(!generateRouterScript(reservation,{...config,delivery:false},proofToken).includes('/certificate add'));
});
test('Senha aleatória de 256 bits é cifrada antes de armazenamento, sem hash/token confundidos',async t=>{
    const old=process.env.EQUIPMENT_ENCRYPTION_KEY;
    process.env.EQUIPMENT_ENCRYPTION_KEY=randomBytes(32).toString('base64');
    t.after(()=>{if(old===undefined)delete process.env.EQUIPMENT_ENCRYPTION_KEY;else process.env.EQUIPMENT_ENCRYPTION_KEY=old;});
    const a=newMonitorCredential(encryptPassword),b=newMonitorCredential(encryptPassword);
    assert.notEqual(a.password,b.password);
    assert.equal(decryptPassword(a.encrypted),a.password);
    assert.equal(a.encrypted.ciphertext.length,43);
    assert.equal(a.encrypted.nonce.length,12);
    assert.equal(a.encrypted.authTag.length,16);
    let args;
    await storeMonitorCredential({query:async(sql,params)=>{assert.match(sql,/provisioning_bootstrap_credentials/);args=params;}},'42',a.encrypted);
    assert.deepEqual(args,['42',a.encrypted.ciphertext,a.encrypted.nonce,a.encrypted.authTag]);
    assert.ok(!JSON.stringify(args).includes(a.password));
});
test('Falha ao guardar credencial reverte a reserva na mesma transação',async()=>{
    const calls=[];
    const client={query:async(sql)=>{
        calls.push(sql);
        if(sql.includes('SELECT host(p.address)'))return {rows:[{address:'10.10.0.4'}]};
        if(sql.includes('INSERT INTO provisioning_reservations'))return {rows:[{id:'42',address:'10.10.0.4',state:'reserved'}]};
        return {rows:[]};
    },release(){}};
    const service=createProvisioningService({connect:async()=>client});
    await assert.rejects(service.reserve({name:'lab'},{userId:'1'},{afterReserve:async(c,row)=>{
        assert.equal(c,client);assert.equal(row.id,'42');
        throw Error('simulated credential failure');
    }}));
    assert.equal(calls.at(-1),'ROLLBACK');
    assert.ok(!calls.includes('COMMIT'));
});
test('Entrega normaliza CSR e utiliza hash do token e endereço real; nega formato/origem inválidos',async()=>{
    const calls=[];
    const svc=createDeliveryService({query:async(sql,args)=>{calls.push({sql,args});return {rows:[{result:{status:'pending'}}]};}});
    assert.deepEqual(await svc.submit(req,'10.10.0.4'),{status:'pending'});
    assert.deepEqual(calls[0].args,['42','10.10.0.4',hashToken(proofToken),csr,createHash('sha256').update(der).digest('hex'),null]);
    await assert.rejects(svc.submit(req,'127.0.0.1'),{code:'BOOTSTRAP_DENIED'});
    await assert.rejects(svc.submit({...req,csr:'not a csr'},'10.10.0.4'),{code:'INVALID_CSR'});
    assert.equal(calls.length,1);
});
test('Entrega falha fechada, informa conflito/rejeição e confirma somente fingerprint válido',async()=>{
    let result=null,args;
    const svc=createDeliveryService({query:async(sql,a)=>{args=a;return {rows:[{result}]};}});
    await assert.rejects(svc.submit(req,'10.10.0.4'),{code:'BOOTSTRAP_DENIED'});
    result={status:'csr_conflict'};
    await assert.rejects(svc.submit(req,'10.10.0.4'),{code:'CSR_CONFLICT'});
    result={status:'rejected'};
    await assert.rejects(svc.submit(req,'10.10.0.4'),{code:'CSR_REJECTED'});
    await assert.rejects(svc.report({id:'42',proofToken,fingerprint:'bad'},'10.10.0.4'),{code:'INVALID_FINGERPRINT'});
    result={status:'rest_reported'};
    assert.deepEqual(await svc.report({id:'42',proofToken,fingerprint:digest},'10.10.0.4'),result);
    assert.deepEqual(args,['42','10.10.0.4',hashToken(proofToken),null,null,digest]);
});
test('Worker assina somente jobs elegíveis recebidos, diferencia rejeição/retry e descarta resultado tardio',async()=>{
    const calls=[];
    const jobs=['1','2','3','4'].map(id=>({reservation_id:id,actor_id:'9',csr}));
    const pool={query:async(sql,args)=>{
        if(sql.includes('sign_jobs'))return {rows:jobs};
        calls.push(args);
        return {rows:[{recorded:args[0]!=='4'}]};
    }};
    const certificates={issue:async({reservationId,actorId,csr:input})=>{
        assert.equal(actorId,'9');assert.equal(input,csr);
        if(reservationId==='2')throw Object.assign(Error(),{code:'INVALID_CSR_SIGNATURE'});
        if(reservationId==='3')throw Object.assign(Error(),{code:'OPENSSL_FAILED'});
        return {id:'8'};
    }};
    assert.deepEqual(await processCertificateJobs(pool,certificates),{issued:1,rejected:1,retry:1,discarded:1});
    assert.deepEqual(calls,[['1','8'],['2',true],['3',false],['4','8']]);
});
test('Rotas de entrega são opt-in, restritas ao listener e usam IP real em vez de cabeçalhos',async t=>{
    const disabled=Fastify();t.after(()=>disabled.close());
    await disabled.register(routes.proofRoutes,{prove:async()=>({status:'tunnel_proven'})});
    assert.equal((await disabled.inject({method:'POST',url:'/certificate',payload:req})).statusCode,404);
    const app=Fastify({trustProxy:false});t.after(()=>app.close());
    await app.register(rateLimit,{global:false});
    await app.register(routes.proofRoutes,{prove:async()=>({status:'tunnel_proven'}),delivery:{
        submit:async(body,source)=>{assert.equal(source,'10.10.0.5');assert.equal(body.csr,csr);return {status:'pending'};},
        report:async(body,source)=>{assert.equal(source,'10.10.0.5');return {status:'rest_reported'};}
    }});
    const headers={'x-forwarded-for':'10.10.0.4'};
    const r=await app.inject({method:'POST',url:'/certificate',payload:req,headers,remoteAddress:'10.10.0.5'});
    assert.equal(r.statusCode,200);assert.equal(r.json().status,'pending');assert.equal(r.headers['cache-control'],'no-store');
    const report=await app.inject({method:'POST',url:'/rest-report',payload:{id:'42',proofToken,fingerprint:digest},headers,remoteAddress:'10.10.0.5'});
    assert.equal(report.json().status,'rest_reported');
    assert.equal((await app.inject({method:'POST',url:'/certificate',payload:{...req,csr:'x'.repeat(8193)}})).statusCode,400);
});
