const {test}=require('node:test');
const assert=require('node:assert/strict');
const {assertRenewalNamespace}=require('../../src/modules/certificates/renewalRuntime');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
test('Listener exige dev e inode iguais e nao usa referencia controlavel por HTTP',()=>{
    const calls=[];
    assertRenewalNamespace(path=>{calls.push(path);return {dev:4,ino:8};});
    assert.deepEqual(calls,['/proc/self/ns/net','/run/mkm-renewal-netns']);
    assert.throws(()=>assertRenewalNamespace(path=>({dev:4,ino:path.startsWith('/proc')?8:9})),{code:'INVALID_NAMESPACE'});
    assert.throws(()=>assertRenewalNamespace(()=>{throw Error('missing');}));
});
test('Templates preservam isolamento, lock compartilhado e flags desabilitadas',()=>{
    const root=resolve(__dirname,'../..');
    const read=p=>readFileSync(resolve(root,p),'utf8');
    const base='deploy/certificates/';
    const unit=read(base+'mikrotik-certificate-renewal-listener.service');
    for(const setting of ['User=mkm_certificate_renewal','NetworkNamespacePath=/run/netns/mkm-vpn',
        'BindReadOnlyPaths=/run/netns/mkm-vpn:/run/mkm-renewal-netns','CapabilityBoundingSet=\n',
        'ProtectSystem=strict','RestrictAddressFamilies=AF_UNIX AF_INET'])assert.ok(unit.includes(setting),setting);
    for(const name of ['plan','sign']){
        const worker=read(base+'mikrotik-certificate-renewal-'+name+'.service');
        assert.match(worker,/PrivateNetwork=yes/);
        assert.match(worker,/RestrictAddressFamilies=AF_UNIX/);
        assert.match(worker,/\/run\/mkm-certificate-manager\/worker.lock/);
    }
    assert.match(read(base+'certificate-manager.env.example'),/^MKM_CERT_RENEWAL_PLAN_ENABLED=0$/m);
    assert.match(read(base+'certificate-manager.env.example'),/^MKM_CERT_RENEWAL_SIGN_ENABLED=0$/m);
    assert.match(read(base+'certificate-renewal-listener.env.example'),/^MKM_RENEWAL_LISTENER_ENABLED=0$/m);
    assert.doesNotMatch(read('deploy/wireguard/isolation.nft'),/8788/);
    assert.match(read('deploy/wireguard/isolation-renewal.nft'),/tcp dport \{ 8787, 8788 \} accept/);
});
