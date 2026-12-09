const {test}=require('node:test');
const assert=require('node:assert/strict');
const {generateRenewalStageScript:stage,generateRenewalTransportScript:transport}=require('../../src/modules/certificates/routerRenewalStage');
const cfg={reservationId:'42',renewalId:'7',host:'10.10.0.4',token:Buffer.alloc(32,1).toString('base64url'),keyPassphrase:Buffer.alloc(32,2).toString('base64url'),hubPublicKey:Buffer.alloc(32,3).toString('base64'),previousFingerprint:'a'.repeat(64)};
test('Gerador rejeita IDs, host, tokens, fingerprints e chaves malformados antes de interpolar',()=>{
    for(const patch of [{reservationId:'1"; /system reboot'},{renewalId:'9223372036854775808'},{host:'10.10.0.3'},{token:'bad'},{keyPassphrase:cfg.token},{hubPublicKey:'bad'},{previousFingerprint:'A'.repeat(64)}])assert.throws(()=>stage({...cfg,...patch}));
    assert.throws(()=>transport({...cfg,host:'10.10.0.4\n/system reboot'}));
});
test('RSC restringe envio ao peer esperado, guard de saida e tres rotas fixas',()=>{
    const s=stage(cfg);
    assert.ok(s.indexOf('protecao de saida fora de ordem')<s.indexOf('/tool fetch'));
    assert.ok(s.indexOf('peer incorreto')<s.indexOf('/tool fetch'));
    assert.ok(s.includes(cfg.hubPublicKey));assert.match(s,/http:\/\/10\.10\.0\.1:8788\/renewal\//);
    assert.match(s,/http-max-redirect-count=0/);assert.match(s,/src-address=\$2/);
    for(const route of ['discover','csr','poll'])assert.ok(s.includes(`$mkPost "${route}"`));
    assert.doesNotMatch(s,/https?:\/\/(?!10\.10\.0\.1:8788)/);
});
test('Staging preserva certificado ativo, sem scheduler, mudanca de usuarios ou servicos',()=>{
    const s=stage(cfg);
    assert.match(s,/mkm-renewal-42-7/);assert.ok(s.includes(cfg.previousFingerprint));
    assert.doesNotMatch(s,/\/ip service (set|disable|enable|remove|add)|\/user (add|set|remove|disable)|\/system scheduler|\/system script add|\/interface wireguard (set|disable|remove)/);
    assert.match(s,/fingerprint=\$mkFingerprint and private-key=yes/);
    assert.match(s,/certificado REST anterior preservado/);
});
test('Persistencia usa flash quando presente e journal antes de gerar e enviar CSR',()=>{
    const s=stage(cfg);
    assert.match(s,/mkPrefix "flash\/"/);
    assert.ok(s.indexOf('contents="creating"')<s.indexOf('/certificate create-certificate-request'));
    assert.ok(s.indexOf('contents="prepared"')<s.indexOf('$mkPost "csr"'));
    assert.match(s,/nao criar chave para job ja iniciado/);assert.match(s,/estado parcial; revisar localmente/);
    assert.match(s,/contents=\("ready:" \. \$mkFingerprint\)/);
    assert.match(s,/fingerprint=\$mkReadyFingerprint and private-key=yes/);
});
test('Somente CSR publica segue na solicitacao; chave cifrada fica em arquivo local',()=>{
    const s=stage(cfg);
    const bodies=s.split('\n').filter(l=>l.includes(':serialize to=json'));
    assert.equal(bodies.length,3);
    assert.ok(bodies.every(l=>!l.includes('$mkEncryptedKey')&&!l.includes('$mkPass')&&!l.includes('$mkKeyFile')));
    assert.match(s,/key-passphrase=\$mkPass/);assert.match(s,/contents=\$mkEncryptedKey/);
    assert.match(s,/import file-name=\$mkKeyFile passphrase=\$mkPass/);
    assert.doesNotMatch(s,/export-certificate|upload=yes/);
});
test('Preparacao de transporte nao inclui segredos nem altera regras existentes',()=>{
    const s=transport(cfg);
    assert.ok(!s.includes(cfg.token)&&!s.includes(cfg.keyPassphrase));
    assert.match(s,/chain=output action=drop dst-address=10\.10\.0\.1\/32 protocol=tcp dst-port=8788 out-interface=!wg-mkm/);
    assert.match(s,/chain=input action=accept in-interface=wg-mkm src-address=10\.10\.0\.1\/32 dst-address="10\.10\.0\.4\/32" protocol=tcp src-port=8788 connection-state=established/);
    assert.match(s,/regras existentes; revisar/);
    assert.doesNotMatch(s,/\/ip firewall filter (remove|set|disable|enable)|\/ip service (set|disable|enable)/);
});
