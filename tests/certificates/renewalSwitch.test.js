const {test}=require('node:test');
const assert=require('node:assert/strict');
const {generateRenewalSwitchScript}=require('../../src/modules/certificates/routerRenewalSwitch');
const {runConfirmationCommand}=require('../../src/modules/certificates/renewalConfirmationCommand');
const config={reservationId:'1',renewalId:'2',host:'10.10.0.4',previousFingerprint:'a'.repeat(64),fingerprint:'b'.repeat(64)};
test('Troca rejeita interpolacao invalida e fingerprints iguais',()=>{
    for(const patch of [{reservationId:'1; /ip service disable www-ssl'},{renewalId:'0'},{host:'10.10.0.1'},{fingerprint:'x'.repeat(64)},{fingerprint:config.previousFingerprint},{previousFingerprint:null}])
        assert.throws(()=>generateRenewalSwitchScript({...config,...patch}));
});
test('Troca exige journal, candidato com chave e fingerprint anterior antes de alterar somente certificado',()=>{
    const script=generateRenewalSwitchScript(config),change='/ip service set www-ssl certificate=$mkName';
    assert.match(script,/mkm-renewal-1-2/);assert.match(script,/flash\//);
    for(const guard of ['journal ausente','journal divergente','candidato invalido','certificado anterior divergente','REST alterado externamente'])
        assert.ok(script.indexOf(guard)>=0&&script.indexOf(guard)<script.indexOf(change));
    assert.equal(script.split(change).length,2);
    assert.match(script,/fingerprint=\$mkNewFp and private-key=yes/);
    assert.match(script,/fingerprint=\$mkOldFp and private-key=yes/);
    assert.doesNotMatch(script,/\/certificate (?:remove|import|add)|\/user (?:add|set)|\/ip firewall|\/tool fetch|\/system scheduler|\/ip service (?:disable|enable)|\btoken\b|passphrase/);
    assert.ok(script.indexOf('candidato ja selecionado')<script.indexOf(change));
});
function fixture({status='confirmed',failRole=false,failConfirm=false}={}){
    const calls=[];const client={query:async sql=>{calls.push(sql);if(failRole)throw Error('role');},release:destroy=>calls.push(['release',destroy])};
    const pool={connect:async()=>{calls.push('connect');return client;},end:async()=>{calls.push('end');}};
    return {calls,input:{args:['1','2'],env:{MKM_CERT_RENEWAL_CONFIRM_ENABLED:'1'},openPool:()=>{calls.push('open');return pool;},createConfirmation:(db,opts)=>{
        assert.equal(db,client);assert.deepEqual(opts,{enabled:true});return {confirm:async(id,job)=>{calls.push([id,job]);if(failConfirm)throw Error('db');return {status,secret:'never'};}};
    }}};
}
test('Comando exige flag e IDs antes de abrir pool',async()=>{
    for(const override of [{env:{}},{args:['1']},{args:['1','2','3']},{args:['0','2']}]){
        const {calls,input}=fixture();await assert.rejects(runConfirmationCommand({...input,...override}));assert.deepEqual(calls,[]);
    }
});
test('Comando assume role restrita antes de verificar e nao retorna segredos',async()=>{
    const {calls,input}=fixture();assert.deepEqual(await runConfirmationCommand(input),{status:'confirmed'});
    assert.deepEqual(calls,['open','connect','SET ROLE mkm_certificate_verifier',['1','2'],['release',true],'end']);
});
test('Comando nao confirma sem role e encerra conexao em falhas',async()=>{
    for(const options of [{failRole:true},{failConfirm:true},{status:'unknown'}]){
        const {calls,input}=fixture(options);await assert.rejects(runConfirmationCommand(input));
        assert.deepEqual(calls.slice(-2),[['release',true],'end']);
        if(options.failRole)assert.ok(!calls.some(x=>Array.isArray(x)&&x[0]==='1'));
    }
});
test('Comando preserva resultado inconclusivo sem solicitar rollback',async()=>{
    for(const status of ['verification_failed','not_ready','ineligible','already_confirmed']){
        const {input}=fixture({status});assert.deepEqual(await runConfirmationCommand(input),{status});
    }
});
