const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {assertBootstrapNamespace,startupErrorCode}=require('../../src/modules/bootstrap/bootstrapRuntime');
const root=path.resolve(__dirname,'../..');

test('Namespace exige dispositivo e inode correspondentes',()=>{
    const calls=[];
    assertBootstrapNamespace(p=>{calls.push(p);return {dev:1,ino:2};});
    assert.deepEqual(calls,['/proc/self/ns/net','/run/netns/mkm-vpn']);
    for(const mismatch of [{dev:3,ino:2},{dev:1,ino:3}]) {
        assert.throws(()=>assertBootstrapNamespace(p=>p.startsWith('/proc')?{dev:1,ino:2}:mismatch),{code:'INVALID_NAMESPACE'});
    }
    assert.throws(()=>assertBootstrapNamespace(()=>{throw Object.assign(new Error('private'),{code:'EACCES'});}),{code:'EACCES'});
});

test('Diagnostico usa lista fechada de codigos e nunca mensagem arbitraria',()=>{
    for(const code of ['EACCES','INVALID_NAMESPACE','EADDRINUSE'])assert.equal(startupErrorCode({code}),code);
    for(const error of [null,new Error('TOKEN_SECRET'),{code:'TOKEN_SECRET'},{code:'path /private'}])assert.equal(startupErrorCode(error),'UNKNOWN_ERROR');
});

test('Drop-in opt-in executa helper restrito a conta Bootstrap Proof',()=>{
    const read=p=>fs.readFileSync(path.join(root,'deploy/bootstrap',p),'utf8');
    assert.match(read('mikrotik-bootstrap-namespace-access.service'),/^ExecStart=\/bin\/bash .*grant-namespace-access\.sh$/m);
    assert.match(read('mikrotik-bootstrap-namespace-access.service'),/^BindsTo=mikrotik-wireguard-hub\.service$/m);
    assert.match(read('mikrotik-bootstrap-proof.service.d/10-namespace-access.conf'),/^Requires=mikrotik-bootstrap-namespace-access\.service$/m);
    const helper=read('grant-namespace-access.sh');
    assert.match(helper,/ACCOUNT=mkm_bootstrap_proof/);
    assert.match(helper,/setfacl -m "u:\$ACCOUNT:--x"/);
    assert.doesNotMatch(helper,/chmod\s/);
    const probe=read('check-bootstrap-proof.sh');
    assert.match(probe,/ip netns exec mkm-vpn curl/);
    assert.match(probe,/\[ "\$code" = 400 \]/);
});
