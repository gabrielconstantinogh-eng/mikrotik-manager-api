const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync,spawn}=require('node:child_process');
const {readlinkSync,readFileSync,readdirSync,writeFileSync,mkdtempSync,rmSync,statSync}=require('node:fs');
const {resolve,join}=require('node:path');
const {tmpdir}=require('node:os');
const {Client,Pool}=require('pg');
const {createProvisioningService}=require('../../src/modules/provisioning/provisioningService');
const {changeDesired}=require('../../src/modules/wireguard/wireguardRepository');
const {RouterOSRestClient}=require('../../src/integrations/routeros/routerosRestClient');
const {getMonitoringCredentials}=require('../../src/modules/monitoring/configuration/monitoringRepository');
const {collectResources}=require('../../src/modules/monitoring/collectors/resourceCollector');
const {once}=require('node:events');
const {X509Certificate}=require('node:crypto');
const {createCertificateSigner,fingerprint}=require('../../src/modules/certificates/certificateSigner');
const {createCertificateService}=require('../../src/modules/certificates/certificateService');
const {createBootstrapService}=require('../../src/modules/bootstrap/bootstrapService');
const {createActivationService}=require('../../src/modules/bootstrap/activationService');
const {connectMonitorTunnel}=require('../../src/integrations/routeros/monitorTunnel');
const {issueToken}=require('../../src/modules/provisioning/provisioningValidation');
const {newMonitorCredential,storeMonitorCredential}=require('../../src/modules/bootstrap/certificateDelivery');
const {encryptPassword}=require('../../src/shared/security/credentialEncryptionService');
const {randomBytes}=require('node:crypto');
const root=resolve(__dirname,'../..');
const deployment=resolve(root,'deploy/wireguard');
const IP='/usr/sbin/ip', WG='/usr/bin/wg';
const cmd=(file,args,options={})=>execFileSync(file,args,{encoding:'utf8',timeout:15000,...options});
const ip=(...args)=>cmd(IP,args);
const ns=(name,...args)=>ip('netns','exec',name,...args);
const wg=(...args)=>cmd(WG,args);
const pub=privateKey=>cmd(WG,['pubkey'],{input:privateKey}).trim();
const ping=(name,target,count=1)=>ns(name,'ping','-n','-c',String(count),'-W','1',target);
const fails=operation=>{
    assert.throws(operation,error=>error.status===1);
};
function counter(chain){
    const rules=JSON.parse(ns('mkm-vpn','nft','-j','list','chain','inet','mkm_isolation',chain));
    return rules.nftables.flatMap(item=>item.rule?.expr??[])
        .reduce((sum,expr)=>sum+(expr.counter?.packets??0),0);
}
// Wait for a bounded, successful shutdown. Never wait for an exit
// event that has already occurred, and never count SIGKILL as success.
async function stopChild(child,label){
    if(child.exitCode!==null||child.signalCode!==null){
        assert.fail(label+' exited before requested stop: '+child.exitCode+'/'+child.signalCode);
    }
    let timer;
    try{
        const exited=once(child,'exit');
        assert.ok(child.kill('SIGTERM'),label+' SIGTERM failed');
        const [code,signal]=await Promise.race([exited,new Promise((_,reject)=>{
            timer=setTimeout(()=>reject(Error(label+' shutdown timeout (10s)')),10000);
        })]);
        assert.ok(code===0||(code===null&&signal==='SIGTERM'),label+' shutdown failed: '+code+'/'+signal);
    }catch(error){
        if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
        throw error;
    }finally{clearTimeout(timer);}
}
function startTcp(t,namespace){
    const child=spawn(IP,['netns','exec',namespace,process.execPath,'-e',
        "const net=require('node:net');let n=0;for(const p of [8443,8080])net.createServer(s=>s.end('ok')).listen(p,'0.0.0.0',()=>{if(++n===2)console.log('ready')})"],
        {stdio:['ignore','pipe','pipe']});
    t.after(()=>{if(child.exitCode===null)child.kill('SIGTERM');});
    return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('TCP fixture timeout')),5000);
        child.once('error',error=>{clearTimeout(timer);reject(error);});
        child.once('exit',code=>{clearTimeout(timer);reject(new Error('TCP fixture exited '+code));});
        child.stdout.on('data',data=>{
            if(data.toString().includes('ready')){clearTimeout(timer);resolve(child);}
        });
    });
}
function tcp(namespace,host,port){
    return ns(namespace,process.execPath,'-e',
        "const net=require('node:net');const s=net.connect(Number(process.argv[2]),process.argv[1]);s.setTimeout(1500);s.on('data',()=>{s.destroy();process.exit(0)});s.on('timeout',()=>process.exit(1));s.on('error',()=>process.exit(1));s.on('end',()=>process.exit(1));",
        host,String(port));
}

test('Runtime integrado: bootstrap, TLS, ativação atômica, monitoramento e expiração',{
    skip:process.env.WIREGUARD_RUNTIME_TEST!=='1' && 'Execute somente no laboratório mount/net isolado',
    timeout:90000
},async t=>{
    assert.notEqual(readlinkSync('/proc/self/ns/net'),readlinkSync('/proc/1/ns/net'));
    assert.notEqual(readlinkSync('/proc/self/ns/mnt'),readlinkSync('/proc/1/ns/mnt'));
    assert.deepEqual(JSON.parse(ip('-j','link','show')).map(i=>i.ifname),['lo']);
    assert.equal(ip('netns','list').trim(),'');
    assert.equal(process.getuid(),0);
    const socket=process.env.WIREGUARD_RUNTIME_DB_SOCKET;
    assert.match(socket,/^\/tmp\/mkm-runtime\.[A-Za-z0-9]+\/socket$/);
    assert.ok(statSync(join(socket,'.s.PGSQL.5432')).isSocket());
    const database='mkm_agent_runtime_test';
    const admin=new Client({host:socket,port:5432,user:'postgres',database,connectionTimeoutMillis:3000});
    await admin.connect();
    t.after(()=>admin.end());
    assert.equal((await admin.query("SELECT to_regclass('public.schema_migrations') AS name")).rows[0].name,null);
    for(const file of readdirSync(resolve(root,'migrations')).filter(n=>/^00[1-9]_|^01[012345]_/.test(n)).sort()){
        await admin.query(readFileSync(resolve(root,'migrations',file),'utf8'));
    }
    await admin.query(readFileSync(join(deployment,'agent-role.sql'),'utf8'));
    await admin.query(readFileSync(join(deployment,'monitor-transport-role.sql'),'utf8'));
    await admin.query(readFileSync(resolve(root,'deploy/certificates/certificate-manager-role.sql'),'utf8'));
    await admin.query(readFileSync(resolve(root,'deploy/bootstrap/bootstrap-role.sql'),'utf8'));
    await admin.query(readFileSync(resolve(root,'deploy/bootstrap/certificate-delivery-role.sql'),'utf8'));
    await admin.query(readFileSync(resolve(root,'deploy/bootstrap/activation-role.sql'),'utf8'));
    console.log('[runtime] migrations 001-015 e roles aplicadas');
    const restricted=new Client({host:socket,port:5432,user:'mkm_wireguard_agent',database,connectionTimeoutMillis:3000});
    await restricted.connect();
    t.after(()=>restricted.end());
    assert.equal((await restricted.query('SELECT current_user AS name')).rows[0].name,'mkm_wireguard_agent');
    for(const sql of [
        'SELECT token_hash FROM provisioning_reservations',
        'SELECT password_hash FROM users',
        'SELECT password_ciphertext FROM equipments',
        'SELECT password_ciphertext FROM monitoring_settings',
        "UPDATE provisioning_wireguard_peers SET desired_state='absent'",
        'DELETE FROM provisioning_wireguard_peers',
        'INSERT INTO provisioning_wireguard_peers(reservation_id) VALUES(1)'
    ]) await assert.rejects(restricted.query(sql),{code:'42501'});

    await admin.query("INSERT INTO users(username,password_hash) VALUES('operator','test-only')");
    await admin.query("INSERT INTO provisioning_address_pool(address) VALUES('10.10.0.4'),('10.10.0.5')");
    const pool={connect:async()=>({query:admin.query.bind(admin),release(){}})};
    const provisioning=createProvisioningService(pool);
    const actor={userId:'1'};
    const dir=mkdtempSync(join(tmpdir(),'mkm-runtime-keys-'));
    const namespaces=[];
    const children=[];
    t.after(()=>{
        for(const child of children) if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
        for(const name of namespaces.reverse()){
            try{ip('netns','del',name);}catch{}
        }
        rmSync(dir,{recursive:true,force:true});
    });
    const hubPrivate=wg('genkey');
    const hubKey=join(dir,'hub.key');
    writeFileSync(hubKey,hubPrivate,{mode:0o600});
    const hubPublic=pub(hubPrivate);
    function up(){
        cmd('/bin/bash',[join(deployment,'hub-up.sh'),hubKey,join(deployment,'isolation.nft')]);
        if(!namespaces.includes('mkm-vpn'))namespaces.push('mkm-vpn');
    }
    ip('link','set','lo','up');
    up();
    assert.equal(ns('mkm-vpn','wg','show','mkm-hub','public-key').trim(),hubPublic);
    assert.equal(ns('mkm-vpn','sysctl','-n','net.ipv4.ip_forward').trim(),'0');
    const bootstrap=createBootstrapService({...pool,query:admin.query.bind(admin)},{hubPublicKey:hubPublic});
    const oldKey=process.env.EQUIPMENT_ENCRYPTION_KEY;
    process.env.EQUIPMENT_ENCRYPTION_KEY=randomBytes(32).toString('base64');
    t.after(()=>{if(oldKey===undefined)delete process.env.EQUIPMENT_ENCRYPTION_KEY;else process.env.EQUIPMENT_ENCRYPTION_KEY=oldKey;});
    const clients=[];
    for(let i=0;i<2;i++){
        const name='mkm-client'+(i+1),iface='mkm-c'+(i+1);
        const credential=newMonitorCredential(encryptPassword);
        const reservation=await provisioning.reserve({name},actor,{afterReserve:(client,row)=>storeMonitorCredential(client,row.id,credential.encrypted)});
        const privateKey=wg('genkey'),publicKey=pub(privateKey);
        const file=join(dir,iface+'.key');
        writeFileSync(file,privateKey,{mode:0o600});
        const proofToken=issueToken().token;
        const claim={id:reservation.id,token:reservation.activation_token,publicKey,proofToken};
        assert.equal((await bootstrap.claim(claim)).status,'claimed');
        await assert.rejects(bootstrap.claim(claim),{code:'BOOTSTRAP_DENIED'});
        ip('netns','add',name);namespaces.push(name);
        ip('link','add','dev',iface,'type','wireguard');
        ip('link','set','dev',iface,'netns',name);
        ns(name,'wg','set',iface,'private-key',file,'listen-port',String(51822+i),
            'peer',hubPublic,'allowed-ips','10.10.0.0/24','endpoint','127.0.0.1:51821','persistent-keepalive','1');
        ip('-n',name,'address','add',reservation.address+'/24','dev',iface);
        ip('-n',name,'link','set','lo','up');
        ip('-n',name,'link','set','dev',iface,'up');
        clients.push({name,iface,publicKey,proofToken,monitorPassword:credential.password,...reservation});
    }
    const run=()=>{
        const environment={PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LC_ALL:'C',
            WIREGUARD_AGENT_ENABLED:'1',WIREGUARD_AGENT_BOOTSTRAP_ENABLED:'1',WIREGUARD_AGENT_INTERFACE:'mkm-hub',
            WIREGUARD_AGENT_HUB_PUBLIC_KEY:hubPublic,WIREGUARD_AGENT_DB_SOCKET:socket,
            WIREGUARD_AGENT_DB_NAME:database,WIREGUARD_AGENT_DB_PORT:'5432'};
        return JSON.parse(cmd(IP,['netns','exec','mkm-vpn','/usr/bin/flock','-n',join(dir,'agent.lock'),
            process.execPath,resolve(root,'scripts/wireguard-agent.js')],{env:environment}).trim());
    };
    assert.equal(run().installed,2);
    assert.equal(run().installed,2);
    console.log('[runtime] claim e instalação de dois peers OK');
    const observed=async()=>(await admin.query('SELECT observed_state FROM provisioning_wireguard_peers ORDER BY reservation_id')).rows.map(r=>r.observed_state);
    assert.deepEqual(await observed(),['installed','installed']);

    // Each client initiates a real encrypted handshake, but cannot initiate input.
    for(const client of clients){
        fails(()=>ping(client.name,'10.10.0.1'));
        ping('mkm-vpn',client.address,10);
        assert.match(ns(client.name,'wg','show',client.iface,'latest-handshakes'),/\s[1-9]\d*\s*$/);
    }
    console.log('[runtime] handshakes e ping OK; iniciando listener');
    const proof=spawn(IP,['netns','exec','mkm-vpn',process.execPath,resolve(root,'scripts/bootstrap-proof.js')],{
        env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',MKM_BOOTSTRAP_PROOF_ENABLED:'1',MKM_BOOTSTRAP_DELIVERY_ENABLED:'1',
            MKM_BOOTSTRAP_DB_SOCKET:socket,MKM_BOOTSTRAP_DB_NAME:database},stdio:['ignore','pipe','pipe']
    });
    children.push(proof);
    await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Proof listener timeout')),5000);
        proof.once('error',error=>{clearTimeout(timer);reject(error);});
        proof.once('exit',()=>{clearTimeout(timer);reject(Error('Proof listener exited'));});
        proof.stdout.once('data',()=>{clearTimeout(timer);resolve();});
    });
    console.log('[runtime] listener de prova pronto');
    const ask=(client,id,proofToken,path='/proof',extra={})=>JSON.parse(cmd(IP,['netns','exec',client.name,process.execPath,'-e',
        "const http=require('node:http'),fs=require('node:fs');const body=fs.readFileSync(0);const r=http.request({host:'10.10.0.1',port:8787,path:process.argv[1],method:'POST',agent:false,headers:{'Content-Type':'application/json','Content-Length':body.length,'Connection':'close'}},s=>{let b='';s.on('data',x=>b+=x);s.on('end',()=>console.log(JSON.stringify({code:s.statusCode,body:JSON.parse(b)})))});r.setTimeout(5000,()=>r.destroy());r.on('error',()=>process.exit(1));r.end(body);",path
    ],{input:JSON.stringify({id,proofToken,...extra})}));
    assert.equal(ask(clients[1],clients[0].id,clients[0].proofToken).code,403);
    console.log('[runtime] prova de outro peer rejeitada');
    assert.equal(ask(clients[0],clients[0].id,issueToken().token).code,403);
    console.log('[runtime] token incorreto rejeitado');
    assert.equal(ask(clients[0],clients[0].id,clients[0].proofToken).body.status,'tunnel_proven');
    assert.equal(ask(clients[0],clients[0].id,clients[0].proofToken).code,200);
    console.log('[runtime] prova e retry válidos');
    assert.equal((await bootstrap.status(clients[0].id)).status,'tunnel_proven');
    assert.equal((await bootstrap.status(clients[1].id)).status,'peer_installed');
    const proofRole=new Client({host:socket,user:'mkm_bootstrap_proof',database});
    await proofRole.connect();
    t.after(()=>proofRole.end());
    await assert.rejects(proofRole.query('SELECT proof_hash FROM provisioning_bootstrap_sessions'),{code:'42501'});
    await assert.rejects(proofRole.query("UPDATE provisioning_wireguard_peers SET desired_state='absent'"),{code:'42501'});
    await assert.rejects(proofRole.query('SELECT password_ciphertext FROM provisioning_bootstrap_credentials'),{code:'42501'});
    console.log('[runtime] role restrita OK; listener mantido para entrega');
    const inputBefore=counter('input');
    fails(()=>ping(clients[0].name,'10.10.0.1'));
    assert.ok(counter('input')>inputBefore);
    // Prove the nft forward rule itself, independently of sysctl.
    ns('mkm-vpn','sysctl','-qw','net.ipv4.ip_forward=1');
    const before=counter('forward');
    fails(()=>ping(clients[0].name,clients[1].address));
    assert.ok(counter('forward')>before);
    fails(()=>ping(clients[1].name,clients[0].address));
    ns('mkm-vpn','sysctl','-qw','net.ipv4.ip_forward=0');
    const tcpFixture=await startTcp(t,clients[0].name);
    children.push(tcpFixture);
    tcp(clients[0].name,'127.0.0.1',8080); // Service is genuinely listening.
    tcp('mkm-vpn',clients[0].address,8443);
    fails(()=>tcp('mkm-vpn',clients[0].address,8080));

    const c=clients[0];
    // Replace the plaintext TCP fixture with a TLS-authenticated RouterOS stub.
    await stopChild(tcpFixture,'TCP fixture');
    console.log('[runtime] servidor TCP de teste encerrado antes do HTTPS');
    console.log('[runtime] isolamento OK');
    const keyFile=join(dir,'rest.key'),certFile=join(dir,'rest.pem');
    const caKey=join(dir,'ca.key'),caFile=join(dir,'ca.pem'),csrFile=join(dir,'rest.csr');
    cmd('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','365',
        '-subj','/CN=MKM disposable CA','-addext','basicConstraints=critical,CA:TRUE',
        '-addext','keyUsage=critical,keyCertSign,cRLSign','-keyout',caKey,'-out',caFile],{stdio:'ignore'});
    cmd('/usr/bin/openssl',['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=untrusted',
        '-addext','subjectAltName=IP:8.8.8.8','-keyout',keyFile,'-out',csrFile],{stdio:'ignore'});
    const certRole=new Client({host:socket,user:'mkm_certificate_manager',database});
    await certRole.connect();
    t.after(()=>certRole.end());
    for(const sql of ['SELECT password_ciphertext FROM monitoring_settings','SELECT token_hash FROM provisioning_reservations',
        "UPDATE provisioning_wireguard_peers SET desired_state='absent'"])
        await assert.rejects(certRole.query(sql),{code:'42501'});
    const certPool={query:certRole.query.bind(certRole),connect:async()=>({query:certRole.query.bind(certRole),release(){}})};
    const signer=createCertificateSigner({caCertPath:caFile,caKeyPath:caKey,caFingerprint:fingerprint(new X509Certificate(readFileSync(caFile)))});
    const certificates=createCertificateService(certPool,signer);
    const input={reservationId:c.id,actorId:'1',csr:readFileSync(csrFile,'utf8')};
    // CSR and certificate travel over the real encrypted tunnel. Signing is
    // performed by the existing CLI with its own PostgreSQL role.
    assert.equal(ask(clients[1],c.id,c.proofToken,'/certificate',{csr:input.csr}).code,403);
    assert.equal(ask(clients[1],clients[1].id,clients[1].proofToken,'/certificate',{csr:input.csr}).code,403);
    assert.equal(ask(c,c.id,c.proofToken,'/certificate',{csr:input.csr}).body.status,'pending');
    assert.equal(ask(c,c.id,c.proofToken,'/certificate',{csr:input.csr}).body.status,'pending');
    assert.equal((await bootstrap.status(c.id)).status,'csr_pending');
    const worker=()=>JSON.parse(cmd(process.execPath,[resolve(root,'scripts/certificate-manager.js'),'bootstrap'],{
        env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',MKM_CERTIFICATE_MANAGER_ENABLED:'1',
            MKM_CERT_DB_SOCKET:socket,MKM_CERT_DB_NAME:database,MKM_CERT_CA_CERT:caFile,
            MKM_CERT_CA_KEY:caKey,MKM_CERT_CA_FINGERPRINT:fingerprint(new X509Certificate(readFileSync(caFile)))}
    }).trim());
    assert.equal(worker().issued,1);
    assert.equal(worker().issued,0);
    const delivered=ask(c,c.id,c.proofToken,'/certificate',{csr:input.csr});
    assert.equal(delivered.code,200);
    assert.equal(delivered.body.status,'certificate_ready');
    const issued=(await admin.query('SELECT id::text AS id,certificate_pem,fingerprint_sha256 FROM provisioning_certificates WHERE reservation_id=$1',[c.id])).rows[0];
    assert.equal(delivered.body.certificate,issued.certificate_pem);
    assert.equal(delivered.body.fingerprint,issued.fingerprint_sha256);
    assert.deepEqual(ask(c,c.id,c.proofToken,'/certificate',{csr:input.csr}).body,delivered.body);
    assert.equal((await bootstrap.status(c.id)).status,'certificate_ready');
    assert.equal((await certificates.issue(input)).id,issued.id);
    console.log('[runtime] CSR vinculada, worker separado e entrega idempotente OK');
    assert.equal(new X509Certificate(issued.certificate_pem).subjectAltName,'IP Address:'+c.address);
    const nextCsr=join(dir,'next.csr');
    cmd('/usr/bin/openssl',['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=next',
        '-keyout',join(dir,'next.key'),'-out',nextCsr],{stdio:'ignore'});
    const nextInput={...input,csr:readFileSync(nextCsr,'utf8')};
    assert.equal(ask(c,c.id,c.proofToken,'/certificate',{csr:nextInput.csr}).code,409);
    assert.equal(ask(c,c.id,c.proofToken,'/rest-report',{fingerprint:'0'.repeat(64)}).code,403);
    await assert.rejects(certRole.query('SELECT password_ciphertext FROM provisioning_bootstrap_credentials'),{code:'42501'});
    await assert.rejects(certificates.issue(nextInput),{code:'CERTIFICATE_RENEWAL_TOO_EARLY'});
    assert.deepEqual(await certificates.due(),[]);
    writeFileSync(certFile,issued.certificate_pem,{mode:0o600});
    const fixture=spawn(IP,['netns','exec',c.name,process.execPath,'-e',
        "const https=require('node:https'),fs=require('node:fs');https.createServer({key:fs.readFileSync(process.argv[1]),cert:fs.readFileSync(process.argv[2])},(req,res)=>{if(req.headers.authorization!=='Basic '+Buffer.from('mkm-monitor:'+process.env.MKM_TEST_REST_PASSWORD).toString('base64')){res.statusCode=401;return res.end('{}')}res.end(JSON.stringify(req.url==='/rest/system/resource'?{'cpu-load':'7',uptime:'1h'}:{name:'router-lab'}))}).listen(8443,'0.0.0.0',()=>console.log('ready'))",
        keyFile,certFile],{env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',MKM_TEST_REST_PASSWORD:c.monitorPassword},stdio:['ignore','pipe','pipe']});
    children.push(fixture);
    await new Promise((resolve,reject)=>{
        let diagnostic='';
        fixture.stderr.on('data',chunk=>{
            diagnostic=(diagnostic+chunk.toString()).slice(-4096);
        });
        const timer=setTimeout(()=>reject(Error('TLS fixture timeout')),5000);
        fixture.once('error',error=>{clearTimeout(timer);reject(error);});
        fixture.once('close',(code,signal)=>{
            clearTimeout(timer);
            const category=diagnostic.match(/\b(?:EADDRINUSE|EACCES|ENOENT|ERR_OSSL_[A-Z0-9_]+|ERR_TLS_[A-Z0-9_]+)\b/)?.[0]||'unknown';
            reject(Error('TLS fixture exited: '+code+'/'+signal+' ('+category+')'));
        });
        fixture.stdout.once('data',()=>{clearTimeout(timer);resolve();});
    });
    console.log('[runtime] servidor HTTPS de teste pronto');
    assert.equal(ask(c,c.id,c.proofToken,'/rest-report',{fingerprint:issued.fingerprint_sha256}).body.status,'rest_reported');
    assert.equal(ask(c,c.id,c.proofToken,'/rest-report',{fingerprint:issued.fingerprint_sha256}).code,200);
    assert.equal((await bootstrap.status(c.id)).status,'rest_reported');
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM equipments')).rows[0].n,0);
    assert.equal(ask(clients[1],clients[1].id,clients[1].proofToken).code,200);
    await stopChild(proof,'Bootstrap Proof');
    assert.equal(proof.exitCode,0);
    console.log('[runtime] informe REST sem ativação e segunda prova OK');
    const brokerPath=join(dir,'rest.sock');
    const broker=spawn(IP,['netns','exec','mkm-vpn',process.execPath,resolve(root,'scripts/monitor-transport.js')],{
        env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',MKM_MONITOR_TRANSPORT_ENABLED:'1',MKM_ACTIVATION_ENABLED:'1',MKM_MONITOR_TRANSPORT_SOCKET:brokerPath,
            MKM_MONITOR_DB_SOCKET:socket,MKM_MONITOR_DB_NAME:database},stdio:['ignore','pipe','pipe']
    });
    children.push(broker);
    await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Broker timeout')),5000);
        broker.once('error',error=>{clearTimeout(timer);reject(error);});
        broker.once('exit',()=>{clearTimeout(timer);reject(Error('Broker exited'));});
        broker.stdout.once('data',()=>{clearTimeout(timer);resolve();});
    });
    const transportRole=new Client({host:socket,user:'mkm_monitor_transport',database});
    await transportRole.connect();
    t.after(()=>transportRole.end());
    await assert.rejects(transportRole.query('SELECT password_ciphertext FROM monitoring_settings'),{code:'42501'});
    await assert.rejects(transportRole.query("UPDATE provisioning_wireguard_peers SET desired_state='absent'"),{code:'42501'});
    process.env.MKM_MONITOR_TRANSPORT_ENABLED='1';
    process.env.MKM_MONITOR_TRANSPORT_SOCKET=brokerPath;
    t.after(()=>{delete process.env.MKM_MONITOR_TRANSPORT_ENABLED;delete process.env.MKM_MONITOR_TRANSPORT_SOCKET;});
    const getCredentials=id=>getMonitoringCredentials(id,{database:admin});
    const createClient=credentials=>new RouterOSRestClient(credentials,{ca:readFileSync(caFile)});
    const activationPool=new Pool({host:socket,port:5432,user:'postgres',database,max:4,connectionTimeoutMillis:3000});
    t.after(()=>activationPool.end());
    await assert.rejects(transportRole.query('SELECT password_ciphertext FROM provisioning_bootstrap_credentials'),{code:'42501'});
    const connect=(id,host,activation)=>connectMonitorTunnel({id,host,path:brokerPath,activation});
    await assert.rejects(connect(c.id,c.address,false),{code:'MONITOR_TRANSPORT_DENIED'});
    await assert.rejects(connect(clients[1].id,clients[1].address,true),{code:'MONITOR_TRANSPORT_DENIED'});
    await assert.rejects(connect(c.id,clients[1].address,true),{code:'MONITOR_TRANSPORT_DENIED'});
    const activation=createActivationService(activationPool,{createClient});
    await assert.rejects(activation.activate(clients[1].id,'1'),{code:'ACTIVATION_NOT_READY'});
    const badPassword=createActivationService(activationPool,{createClient,decrypt:()=> 'wrong'});
    await assert.rejects(badPassword.activate(c.id,'1'),{code:'AUTH_ERROR'});
    const badCA=createActivationService(activationPool,{createClient:credentials=>new RouterOSRestClient(credentials,{ca:[]})});
    await assert.rejects(badCA.activate(c.id,'1'),error=>error.statusCode===502);
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM equipments')).rows[0].n,0);
    // Real TLS verification succeeds but injected DB persistence failure rolls
    // back equipment/settings, leaving the pending credential and CSR intact.
    const broken=createActivationService(activationPool,{createClient,storeMetrics:async()=>{throw Error('lab forced rollback');}});
    await assert.rejects(broken.activate(c.id,'1'),/lab forced rollback/);
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM equipments')).rows[0].n,0);
    assert.equal((await bootstrap.status(c.id)).status,'rest_reported');
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM provisioning_bootstrap_credentials WHERE reservation_id=$1',[c.id])).rows[0].n,1);
    // Two independent service instances exercise database idempotence.
    const competing=createActivationService(activationPool,{createClient});
    const results=await Promise.all([activation.activate(c.id,'1'),competing.activate(c.id,'1')]);
    assert.deepEqual(results[0],results[1]);
    assert.equal(results[0].status,'active');
    const equipment={id:results[0].equipment_id};
    assert.deepEqual(await activation.activate(c.id,'1'),results[0]);
    assert.equal((await bootstrap.status(c.id)).status,'active');
    assert.equal(await bootstrap.abort(c.id,'1'),false);
    assert.equal((await proofRole.query('SELECT public.mkm_bootstrap_prove($1::bigint,$2::inet,$3::bytea) AS proven',[c.id,c.address,require('../../src/modules/provisioning/provisioningValidation').hashToken(c.proofToken)])).rows[0].proven,false);
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM provisioning_bootstrap_credentials WHERE reservation_id=$1',[c.id])).rows[0].n,0);
    assert.equal((await admin.query('SELECT count(*)::int AS n FROM provisioning_activations WHERE reservation_id=$1',[c.id])).rows[0].n,1);
    assert.equal((await admin.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='provisioning.activated' AND entity_id=$1",[c.id])).rows[0].n,1);
    assert.equal((await admin.query("SELECT count(*)::int AS n FROM monitoring_metrics WHERE equipment_id=$1 AND metric_type='cpu_load' AND value=7",[equipment.id])).rows[0].n,1);
    assert.equal((await admin.query('SELECT status FROM monitoring_settings WHERE equipment_id=$1',[equipment.id])).rows[0].status,'online');
    await assert.rejects(connect(c.id,c.address,true),{code:'MONITOR_TRANSPORT_DENIED'});
    await assert.rejects(admin.query("INSERT INTO equipments(name,host,username) VALUES('manual',$1,'admin')",[c.address]),{code:'23505'});
    await assert.rejects(admin.query("UPDATE equipments SET host='10.10.0.6' WHERE id=$1",[equipment.id]),{code:'23505'});
    await assert.rejects(admin.query("UPDATE equipments SET provisioning_reservation_id=NULL WHERE id=$1",[equipment.id]),{code:'23514'});
    await assert.rejects(admin.query('DELETE FROM equipments WHERE id=$1',[equipment.id]),{code:'23503'});
    await admin.query("UPDATE provisioning_bootstrap_sessions SET created_at=clock_timestamp()-interval '20 minutes',expires_at=clock_timestamp()-interval '1 minute' WHERE reservation_id=$1",[c.id]);
    assert.equal(run().installed,2);
    console.log('[runtime] ativação atômica, rollback, concorrência, primeira coleta e proteção contra expiração OK');
    const credentials=await getCredentials(equipment.id);
    assert.equal(credentials.transport,'isolated');
    assert.equal(credentials.password,c.monitorPassword);
    assert.deepEqual(await createClient(credentials).getIdentity(),{name:'router-lab'});
    const collected=await collectResources(equipment.id,{database:pool,getCredentials,createClient});
    assert.equal(collected.resources.cpuLoad,7);
    assert.equal((await admin.query("SELECT count(*)::int AS count FROM monitoring_metrics WHERE equipment_id=$1 AND metric_type='cpu_load' AND value=7",[equipment.id])).rows[0].count,2);
    await admin.query('UPDATE monitoring_settings SET enabled=false WHERE equipment_id=$1',[equipment.id]);
    await assert.rejects(createClient(credentials).getIdentity(),{code:'MONITOR_TRANSPORT_DENIED'});
    await admin.query('UPDATE monitoring_settings SET enabled=true WHERE equipment_id=$1',[equipment.id]);
    // Revoke the certificate independently of the still-installed peer.
    assert.ok(await certificates.revoke({reservationId:c.id,actorId:'1',certificateId:issued.id}));
    await assert.rejects(createClient(credentials).getIdentity(),{code:'ERR_TLS_MKM_CERTIFICATE_POLICY'});
    await assert.rejects(certificates.issue(input),{code:'CERTIFICATE_CSR_REUSED'});
    const replacement=await certificates.issue(nextInput);
    assert.notEqual(replacement.fingerprint_sha256,issued.fingerprint_sha256);
    await assert.rejects(createClient(credentials).getIdentity(),{code:'ERR_TLS_MKM_CERTIFICATE_REVOKED'});
    await changeDesired(pool,{reservationId:c.id,actorId:'1',desired:'absent'});
    await assert.rejects(certificates.issue({reservationId:c.id,actorId:'1',csr:input.csr}),{code:'CERTIFICATE_RESERVATION_INELIGIBLE'});
    // Even if presented with an outdated local policy, the broker denies a revoked peer.
    await assert.rejects(createClient({...credentials,getCertificateFingerprints:async()=>[issued.fingerprint_sha256]}).getIdentity(),{code:'MONITOR_TRANSPORT_DENIED'});
    // End broker before recreating the namespace; its process pins the old namespace.
    console.log('[runtime] TLS, coleta e revogação OK; encerrando broker');
    await stopChild(broker,'Monitor Transport');
    // Keep the existing recovery/revocation assertions: use second peer for
    // restoration, and verify the first stays revoked.
    ip('-n','mkm-vpn','link','del','dev','mkm-hub');
    ip('netns','del','mkm-vpn');
    up(); // Fresh interface, same persistent key, no saved peers.
    const restored=run();
    assert.equal(restored.installed,1);
    assert.equal(restored.absent,1);
    assert.deepEqual(await observed(),['absent','installed']);
    const result=run();
    assert.equal(result.installed,1);
    assert.equal(result.absent,1);
    assert.deepEqual(await observed(),['absent','installed']);
    const remaining=ns('mkm-vpn','wg','show','mkm-hub','peers').trim();
    assert.equal(remaining,clients[1].publicKey);
    await admin.query("UPDATE provisioning_bootstrap_sessions SET created_at=clock_timestamp()-interval '20 minutes',expires_at=clock_timestamp()-interval '1 minute' WHERE reservation_id=$1",[clients[1].id]);
    assert.equal(run().absent,2);
    assert.equal((await bootstrap.status(clients[1].id)).status,'aborted');
    assert.equal(ns('mkm-vpn','wg','show','mkm-hub','peers').trim(),'');
    console.log('[runtime] recuperação e expiração OK');
});
