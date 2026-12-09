const {test}=require('node:test');
const assert=require('node:assert/strict');
const net=require('node:net');
const https=require('node:https');
const fs=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {execFileSync}=require('node:child_process');
const {once}=require('node:events');
const {X509Certificate}=require('node:crypto');
const {fingerprint}=require('../../src/modules/certificates/certificateSigner');
const {parseRequest,connectMonitorTunnel}=require('../../src/integrations/routeros/monitorTunnel');
const {createMonitorBroker,createAuthorization}=require('../../src/modules/wireguard/monitorBroker');
const {RouterOSRestClient}=require('../../src/integrations/routeros/routerosRestClient');
const {getMonitoringCredentials}=require('../../src/modules/monitoring/configuration/monitoringRepository');

test('Protocolo fechado aceita somente ID e IP provisionável, sem porta ou comandos',()=>{
    assert.deepEqual(parseRequest('MKM1 42 10.10.0.4\n'),{id:'42',host:'10.10.0.4'});
    for(const line of ['MKM1 42 10.10.0.3\n','MKM1 42 10.10.0.4 22\n','MKM1 0 10.10.0.4\n',
        'MKM1 9223372036854775808 10.10.0.4\n','MKM1 42 localhost\n',
        'MKM1 42 10.10.0.4\nanything','MKM1 42 10.10.0.04\n']) assert.throws(()=>parseRequest(line));
});

test('Autorização consulta identidade, destino, vínculo e estado atual a cada conexão',async()=>{
    let count=0;
    const authorize=createAuthorization({query:async(sql,args)=>{
        assert.deepEqual(args,['42','10.10.0.4']);
        for(const field of ['e.provisioning_reservation_id','m.enabled','m.rest_port=8443',
            "w.desired_state='present'","w.observed_state='installed'",'p.enabled','host(r.address)=$2'])
            assert.ok(sql.includes(field),field);
        return {rowCount:count++===0?1:0};
    }});
    assert.equal(await authorize({id:'42',host:'10.10.0.4'}),true);
    assert.equal(await authorize({id:'42',host:'10.10.0.4'}),false);
});

test('Credenciais selecionam transporte pelo vínculo, nunca pelo endereço',async()=>{
    const row={host:'10.10.0.4',rest_port:8443,username:'test',password_ciphertext:Buffer.from('test')};
    const get=reservation=>getMonitoringCredentials('42',{database:{query:async()=>({rows:[{...row,provisioning_reservation_id:reservation}]})},decrypt:()=> 'secret'});
    assert.deepEqual(await get(null),{host:row.host,port:8443,username:'test',password:'secret'});
    const managed=await get('9');
    assert.equal(managed.transport,'isolated');
    assert.equal(managed.equipmentId,'42');
    assert.equal(typeof managed.getCertificateFingerprints,'function');
});

test('Canal nega destino sem autorização, falha do banco e indisponibilidade sem fallback',async t=>{
    const dir=fs.mkdtempSync(join(tmpdir(),'mkm-tunnel-'));
    const path=join(dir,'rest.sock');
    let mode='deny',dials=0;
    const broker=createMonitorBroker({authorize:async()=>{if(mode==='error')throw Error('db');return mode==='allow';},
        dial:()=>{dials++;throw Error('dial');}});
    broker.server.listen(path);
    await once(broker.server,'listening');
    t.after(()=>{broker.close();fs.rmSync(dir,{recursive:true,force:true});});
    const connect=()=>connectMonitorTunnel({id:'42',host:'10.10.0.4',path});
    await assert.rejects(connect(),{code:'MONITOR_TRANSPORT_DENIED'});
    mode='error';
    await assert.rejects(connect(),{code:'MONITOR_TRANSPORT_UNAVAILABLE'});
    assert.equal(dials,0);
    mode='allow';
    await assert.rejects(connect(),{code:'MONITOR_TRANSPORT_UNAVAILABLE'});
    assert.equal(dials,1);
    await assert.rejects(connectMonitorTunnel({id:'42',host:'10.10.0.4',path:join(dir,'missing.sock')}),{code:'MONITOR_TRANSPORT_UNAVAILABLE'});
});

test('TLS real através do socket preserva CA e SAN IP, credenciais e nega fallback',async t=>{
    const dir=fs.mkdtempSync(join(tmpdir(),'mkm-tls-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const path=join(dir,'rest.sock'),key=join(dir,'key.pem'),cert=join(dir,'cert.pem');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
        '-subj','/CN=lab','-addext','subjectAltName=IP:10.10.0.4',
        '-keyout',key,'-out',cert],{stdio:'ignore'});
    const ca=fs.readFileSync(cert);
    let hits=0,authorized=true,allowed=[fingerprint(new X509Certificate(ca))];
    const server=https.createServer({key:fs.readFileSync(key),cert:ca},(req,res)=>{
        hits++;
        assert.equal(req.headers.authorization,'Basic '+Buffer.from('monitor:secret').toString('base64'));
        assert.equal(req.url,'/rest/system/identity');
        res.end(JSON.stringify({name:'lab'}));
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const broker=createMonitorBroker({authorize:async()=>authorized,dial:()=>net.createConnection({host:'127.0.0.1',port:server.address().port})});
    broker.server.listen(path);await once(broker.server,'listening');
    t.after(()=>broker.close());
    const previous=[process.env.MKM_MONITOR_TRANSPORT_ENABLED,process.env.MKM_MONITOR_TRANSPORT_SOCKET];
    t.after(()=>{for(const [i,k] of ['MKM_MONITOR_TRANSPORT_ENABLED','MKM_MONITOR_TRANSPORT_SOCKET'].entries()){
        if(previous[i]===undefined)delete process.env[k];else process.env[k]=previous[i];
    }});
    process.env.MKM_MONITOR_TRANSPORT_ENABLED='1';
    process.env.MKM_MONITOR_TRANSPORT_SOCKET=path;
    const client=(host='10.10.0.4',trust=ca)=>new RouterOSRestClient({host,port:8443,username:'monitor',password:'secret',transport:'isolated',equipmentId:'42',getCertificateFingerprints:async()=>allowed},{ca:trust});
    assert.deepEqual(await client().getIdentity(),{name:'lab'});
    assert.equal(hits,1);
    await assert.rejects(client('10.10.0.5').getIdentity(),{code:'ERR_TLS_CERT_ALTNAME_INVALID'});
    await assert.rejects(client('10.10.0.4',[]).getIdentity(),error=>['DEPTH_ZERO_SELF_SIGNED_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN'].includes(error.code));
    assert.equal(hits,1);
    allowed=['0'.repeat(64)];
    await assert.rejects(client().getIdentity(),{code:'ERR_TLS_MKM_CERTIFICATE_REVOKED'});
    allowed=[fingerprint(new X509Certificate(ca))];
    authorized=false;
    await assert.rejects(client().getIdentity(),{code:'MONITOR_TRANSPORT_DENIED'});
    process.env.MKM_MONITOR_TRANSPORT_ENABLED='0';
    await assert.rejects(client().getIdentity(),{code:'MONITOR_TRANSPORT_CONFIG'});
    assert.equal(hits,1);
});

// The real Unix socket exercises the existing CONNECT/UNAVAILABLE protocol.
// A fake pending TCP socket avoids relying on an external address or network.
test('Timeout de TCP remoto autorizado retorna CONNECTION_ERROR e fecha upstream', async t => {
    const dir=fs.mkdtempSync(join(tmpdir(),'mkm-connect-timeout-'));
    const path=join(dir,'rest.sock');
    let upstream, dials=0;
    const broker=createMonitorBroker({handshakeMs:250,authorize:async()=>true,
        dial:()=>{dials++;upstream=new net.Socket();return upstream;}});
    broker.server.listen(path);await once(broker.server,'listening');
    t.after(()=>{broker.close();fs.rmSync(dir,{recursive:true,force:true});});
    await assert.rejects(connectMonitorTunnel({id:'42',host:'10.10.0.4',path}),{code:'CONNECTION_ERROR'});
    assert.equal(dials,1);
    assert.equal(upstream.destroyed,true);
});

test('Timeout de autorizacao permanece erro interno e autorizacao tardia nao conecta', async t => {
    const dir=fs.mkdtempSync(join(tmpdir(),'mkm-auth-timeout-'));
    const path=join(dir,'rest.sock');
    let release, dials=0;
    const pending=new Promise(resolve=>{release=resolve;});
    const broker=createMonitorBroker({handshakeMs:250,authorize:()=>pending,
        dial:()=>{dials++;throw Error('unexpected dial');}});
    broker.server.listen(path);await once(broker.server,'listening');
    t.after(()=>{release(false);broker.close();fs.rmSync(dir,{recursive:true,force:true});});
    await assert.rejects(connectMonitorTunnel({id:'42',host:'10.10.0.4',path}),{code:'MONITOR_TRANSPORT_UNAVAILABLE'});
    release(true);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(dials,0);
});
