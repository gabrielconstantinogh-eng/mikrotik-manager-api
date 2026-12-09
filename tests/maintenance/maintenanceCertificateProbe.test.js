const {test}=require('node:test');
const assert=require('node:assert/strict');
const {buildProbeCommand,parseCsr,marker,runCertificateProbe}=require('../../src/modules/maintenance/maintenanceCertificateProbe');
const p={host:'10.10.0.4',name:'mkm-ssh-probe-0123456789abcdef',pass:'a'.repeat(64),old:'b'.repeat(64),fingerprint:'c'.repeat(64)};
test('Probe opt-in nao abre conexao quando desabilitado',async()=>{
    await assert.rejects(runCertificateProbe(null,{}),/DISABLED/);
});
test('Comandos fixos rejeitam interpolacao e nao trocam REST ou exportam chave',()=>{
    for(const v of [{host:'10.10.0.4;test'},{name:'foo'},{pass:'x"'},{old:'z'.repeat(64)}])assert.throws(()=>buildProbeCommand('generate',{...p,...v}));
    assert.throws(()=>buildProbeCommand('arbitrary',p));
    for(const op of ['inspect','generate','cleanup']){
        const out=buildProbeCommand(op,p);
        assert.doesNotMatch(out,/\/ip service set|\/certificate export|\/user |\/system script add/);
        assert.match(out,/MKM_REST_PROFILE/);
        assert.doesNotMatch(out,/[\r\n%]/);
    }
    assert.match(buildProbeCommand('generate',p),/key-passphrase="a{64}"/);
    assert.match(buildProbeCommand('cleanup',p),/private-key=yes and trusted=no/);
    assert.throws(()=>buildProbeCommand('import',{...p,certificate:'bad'}));
});
test('CSR publica e marcador unico; resposta incompleta ou repetida recusada',()=>{
    const pem='-----BEGIN CERTIFICATE REQUEST-----\n'+Buffer.alloc(90,3).toString('base64').match(/.{1,64}/g).join('\n')+'\n-----END CERTIFICATE REQUEST-----\n';
    const out='MKM_CSR_BEGIN\r\n'+pem.replaceAll('\n','\r\n')+'MKM_CSR_END\r\n';
    assert.equal(parseCsr(out),pem);
    assert.throws(()=>parseCsr(out+out));assert.throws(()=>parseCsr('bad'));
    marker('other\r\nMKM_CANDIDATE_OK\r\n','MKM_CANDIDATE_OK');
    assert.throws(()=>marker('MKM_CANDIDATE_OK\nMKM_CANDIDATE_OK','MKM_CANDIDATE_OK'));
});
