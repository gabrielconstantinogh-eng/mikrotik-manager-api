'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { statSync, mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createKernelGuard } = require('../../src/modules/gateway/gatewayKernelGuard');

test('real isolated kernel: correct peer, reused IP, overlapping prefix and route change', {
    skip: process.env.MKM_GATEWAY_KERNEL_TEST !== '1' && 'Use unshare --net in a disposable namespace',
    timeout: 30000
}, async () => {
    assert.equal(process.getuid(), 0);
    const self = statSync('/proc/self/ns/net'), init = statSync('/proc/1/ns/net');
    assert.ok(self.dev !== init.dev || self.ino !== init.ino, 'Host namespace forbidden');
    const cmd = (file,args,options = {}) => execFileSync(file,args,{
        encoding:'utf8', timeout:3000, env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LC_ALL:'C'}, ...options
    });
    const ip = (...args) => cmd('/usr/sbin/ip',args);
    const wg = (...args) => cmd('/usr/bin/wg',args);
    assert.deepEqual(JSON.parse(ip('-j','link','show')).map(x => x.ifname), ['lo']);
    const dir = mkdtempSync(join(tmpdir(),'mkm-gateway-kernel-'));
    const pub = privateKey => cmd('/usr/bin/wg',['pubkey'],{input:privateKey}).trim();
    let created = false;
    try {
        const privateKey = wg('genkey');
        const hubKey = pub(privateKey), peer = pub(wg('genkey')), other = pub(wg('genkey'));
        const file = join(dir,'hub.key');
        writeFileSync(file,privateKey,{mode:0o600});
        ip('link','add','dev','mkm-hub','type','wireguard');
        created = true;
        wg('set','mkm-hub','private-key',file);
        ip('address','add','10.10.0.1/24','dev','mkm-hub');
        ip('link','set','dev','mkm-hub','up');
        const host = '10.10.0.4', target = {host,wgPublicKey:peer};
        // Only the fixture uses self as namespace handle. A deployed service
        // must compare to an independently bound, supervisor-owned handle.
        const guard = createKernelGuard({hubPublicKey:hubKey,namespaceHandle:'/proc/self/ns/net'});
        wg('set','mkm-hub','peer',peer,'allowed-ips',host+'/32');
        assert.equal(await guard.verifyPeer(target),true,'exact peer and route');
        wg('set','mkm-hub','peer',other,'allowed-ips','10.10.0.0/24');
        assert.equal(await guard.verifyPeer(target),false,'overlap');
        wg('set','mkm-hub','peer',other,'remove');
        assert.equal(await guard.verifyPeer(target),true,'overlap removed');
        wg('set','mkm-hub','peer',peer,'remove');
        wg('set','mkm-hub','peer',other,'allowed-ips',host+'/32');
        assert.equal(await guard.verifyPeer(target),false,'old reservation denied after IP reuse');
        assert.equal(await guard.verifyPeer({host,wgPublicKey:other}),true,'new peer identity');
        ip('route','add','blackhole',host+'/32');
        assert.equal(await guard.verifyPeer({host,wgPublicKey:other}),false,'blocked route denied');
        ip('route','del','blackhole',host+'/32');
        assert.equal(await guard.verifyPeer({host,wgPublicKey:other}),true,'route restored');
        const wrong = createKernelGuard({hubPublicKey:peer,namespaceHandle:'/proc/self/ns/net'});
        assert.equal(await wrong.verifyPeer({host,wgPublicKey:other}),false,'wrong hub denied');
        ip('link','add','dev','mkm-extra','type','wireguard');
        assert.equal(await guard.verifyPeer({host,wgPublicKey:other}),false,'extra WG interface denied');
        ip('link','del','dev','mkm-extra');
        console.log('GATEWAY_KERNEL_IDENTITY_OK');
    } finally {
        if (created) ip('link','del','dev','mkm-hub');
        rmSync(dir,{recursive:true,force:true});
    }
});
