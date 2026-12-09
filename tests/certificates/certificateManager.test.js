const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {execFileSync}=require('node:child_process');
const {X509Certificate}=require('node:crypto');
const {createCertificateSigner,canonicalCsr,fingerprint}=require('../../src/modules/certificates/certificateSigner');
const {createCertificateService}=require('../../src/modules/certificates/certificateService');
const {normalizeFingerprints}=require('../../src/integrations/routeros/certificatePolicy');

function fixture(t){
    const dir=fs.mkdtempSync(join(tmpdir(),'mkm-cert-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const caCertPath=join(dir,'ca.pem'),caKeyPath=join(dir,'ca.key'),csrPath=join(dir,'request.pem');
    const openssl=args=>execFileSync('/usr/bin/openssl',args,{stdio:'ignore'});
    openssl(['req','-x509','-newkey','rsa:2048','-nodes','-days','365','-subj','/CN=MKM Test CA',
        '-addext','basicConstraints=critical,CA:TRUE,pathlen:0','-addext','keyUsage=critical,keyCertSign,cRLSign',
        '-keyout',caKeyPath,'-out',caCertPath]);
    openssl(['req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=attacker-requested',
        '-addext','subjectAltName=DNS:example.com,IP:8.8.8.8',
        '-addext','basicConstraints=critical,CA:TRUE',
        '-keyout',join(dir,'device.key'),'-out',csrPath]);
    const ca=new X509Certificate(fs.readFileSync(caCertPath));
    const config={caCertPath,caKeyPath,caFingerprint:fingerprint(ca)};
    return {dir,ca,config,csr:fs.readFileSync(csrPath,'utf8'),openssl};
}

test('Assinatura real força SAN IP, uso servidor e CA:FALSE; não copia extensões da CSR',async t=>{
    const f=fixture(t),signer=createCertificateSigner(f.config);
    const signed=await signer.sign(f.csr,'10.10.0.4');
    const leaf=new X509Certificate(signed.certificate);
    assert.equal(leaf.subject,'CN=10.10.0.4');
    assert.equal(leaf.subjectAltName,'IP Address:10.10.0.4');
    assert.equal(leaf.ca,false);
    assert.equal(leaf.checkIP('8.8.8.8'),undefined);
    assert.ok(leaf.verify(f.ca.publicKey));
    assert.equal(fingerprint(leaf),signed.fingerprint);
    assert.equal(Date.parse(signed.notAfter)-Date.parse(signed.notBefore),90*86400000);
    assert.equal((await signer.prepare(f.csr)).spkiHash,signed.spkiHash);
    await assert.rejects(signer.sign(f.csr,'10.10.0.1'));
});

test('Rejeita CSR adulterada, formato ambíguo, chave fraca e conteúdo extra',async t=>{
    const f=fixture(t),signer=createCertificateSigner(f.config);
    for(const invalid of ['',f.csr+f.csr,'x'.repeat(8193)])assert.throws(()=>canonicalCsr(invalid));
    const der=canonicalCsr(f.csr).der;
    der[der.length-1]^=1;
    const tampered='-----BEGIN CERTIFICATE REQUEST-----\n'+der.toString('base64').match(/.{1,64}/g).join('\n')+'\n-----END CERTIFICATE REQUEST-----\n';
    await assert.rejects(signer.prepare(tampered));
    f.openssl(['req','-new','-newkey','rsa:1024','-nodes','-subj','/CN=weak',
        '-keyout',join(f.dir,'weak.key'),'-out',join(f.dir,'weak.csr')]);
    await assert.rejects(signer.prepare(fs.readFileSync(join(f.dir,'weak.csr'),'utf8')),{code:'UNSUPPORTED_CSR_KEY'});
});

test('CA exige fingerprint fixado, arquivo privado e ausência de symlink',t=>{
    const f=fixture(t);
    assert.throws(()=>createCertificateSigner({...f.config,caFingerprint:'0'.repeat(64)}),{code:'INVALID_CA'});
    fs.symlinkSync(f.config.caKeyPath,join(f.dir,'link.key'));
    assert.throws(()=>createCertificateSigner({...f.config,caKeyPath:join(f.dir,'link.key')}),{code:'INSECURE_CA_FILE'});
    fs.chmodSync(f.config.caKeyPath,0o644);
    assert.throws(()=>createCertificateSigner(f.config),{code:'INSECURE_CA_FILE'});
});

test('Política de certificados falha fechada e admite no máximo dois fingerprints',()=>{
    const a='a'.repeat(64),b='b'.repeat(64);
    assert.deepEqual([...normalizeFingerprints([a,b])],[a,b]);
    for(const value of [null,[],[a,b,'c'.repeat(64)],['bad']])
        assert.throws(()=>normalizeFingerprints(value),{code:'ERR_TLS_MKM_CERTIFICATE_POLICY'});
});

function serviceFixture(previous=[],eligible=true){
    const calls=[],cert={id:'8',certificate_pem:'public',fingerprint_sha256:'f'.repeat(64)};
    const prepared={pem:'csr',csrHash:'a'.repeat(64),spkiHash:'b'.repeat(64)};
    const signer={prepare:async()=>prepared,sign:async(pem,host)=>{
        calls.push({sign:host});
        return {...prepared,certificate:'public',fingerprint:cert.fingerprint_sha256,serial:'1234',
            notBefore:new Date().toISOString(),notAfter:new Date(Date.now()+90*86400000).toISOString()};
    }};
    const client={query:async(sql,args)=>{
        calls.push({sql,args});
        if(sql.includes('SELECT host(r.address)'))return {rows:eligible?[{address:'10.10.0.4'}]:[]};
        if(sql.startsWith('SELECT id::text'))return {rows:previous};
        if(sql.startsWith('INSERT INTO provisioning_certificates'))return {rows:[cert]};
        if(sql.startsWith('UPDATE provisioning_certificates'))return {rows:[cert]};
        return {rows:[]};
    },release(){}};
    return {service:createCertificateService({connect:async()=>client,query:client.query},signer),calls,cert,prepared};
}
const request={reservationId:'1',actorId:'1',csr:'csr'};
const prior=(days,extra={})=>({id:'7',csr_sha256:'c'.repeat(64),spki_sha256:'d'.repeat(64),
    not_after:new Date(Date.now()+days*86400000),revoked_at:null,...extra});

test('Emissão transacional idempotente, restrita à reserva e auditada',async()=>{
    const f=serviceFixture();
    assert.equal((await f.service.issue(request)).id,'8');
    assert.equal(f.calls.find(c=>c.sign).sign,'10.10.0.4');
    assert.ok(f.calls.some(c=>c.sql?.includes('pg_advisory_xact_lock')));
    assert.ok(f.calls.some(c=>c.sql?.includes('INSERT INTO audit_logs')));
    assert.equal(f.calls.at(-1).sql,'COMMIT');
    const same=prior(80,{csr_sha256:f.prepared.csrHash});
    const g=serviceFixture([same]);
    assert.equal((await g.service.issue(request)).id,'7');
    assert.ok(!g.calls.some(c=>c.sign));
    await assert.rejects(serviceFixture([],false).service.issue(request),{code:'CERTIFICATE_RESERVATION_INELIGIBLE'});
});

test('Janela de renovação, limite de sobreposição, chave nova e revogação',async()=>{
    await assert.rejects(serviceFixture([prior(60)]).service.issue(request),{code:'CERTIFICATE_RENEWAL_TOO_EARLY'});
    const renew=serviceFixture([prior(15)]);
    assert.equal((await renew.service.issue(request)).id,'8');
    await assert.rejects(serviceFixture([prior(15),prior(5)]).service.issue(request),{code:'CERTIFICATE_ROTATION_PENDING'});
    await assert.rejects(serviceFixture([prior(-1,{spki_sha256:renew.prepared.spkiHash})]).service.issue(request),{code:'CERTIFICATE_KEY_REUSED'});
    await assert.rejects(serviceFixture([prior(10,{csr_sha256:renew.prepared.csrHash,revoked_at:new Date()})]).service.issue(request),{code:'CERTIFICATE_CSR_REUSED'});
    assert.equal((await renew.service.revoke({reservationId:'1',actorId:'1',certificateId:'8'})).id,'8');
    assert.ok(renew.calls.some(c=>c.sql?.includes('revoked_at=clock_timestamp()')));
});
