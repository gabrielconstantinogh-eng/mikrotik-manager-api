'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const net = require('node:net');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');
const { encodeRequest, parseRequest, readFrame, assertSocket, createGuardClient, serveGuard } =
    require('../../src/modules/gateway/gatewayGuardProtocol');
const { assertGuardPrivileges } = require('../../scripts/administrative-gateway-guard');

const target = {host:'10.10.0.4',wgPublicKey:Buffer.alloc(32,2).toString('base64')};
const frame = Buffer.from(encodeRequest(target));

test('guard protocol encodes only the reservation peer and validated pool address', () => {
    assert.deepEqual(parseRequest(frame),target);
    assert.equal(encodeRequest({...target,port:22,ticket:'secret',id:'7'}),frame.toString());
    for (const input of [
        {...target,host:'127.0.0.1'}, {...target,host:'10.10.0.1'},
        {...target,wgPublicKey:'not a key'}
    ]) assert.throws(() => encodeRequest(input));
    for (const input of [
        Buffer.from('set mkm-hub\n'), Buffer.concat([frame,frame]),
        Buffer.from(frame.toString().replace('10.10.0.4','10.10.0.04')),
        Buffer.from(frame.toString().replace('\n',' 22\n')),
        Buffer.alloc(129,65)
    ]) assert.throws(() => parseRequest(input));
});

test('guard frame handles fragmentation and rejects surplus, overflow and timeout', async () => {
    const stream = new PassThrough();
    const result = readFrame(stream);
    stream.write(frame.subarray(0,5));
    stream.write(frame.subarray(5));
    assert.deepEqual(await result,frame);
    stream.destroy();
    for (const input of [Buffer.concat([frame,frame]),Buffer.alloc(129,65),null]) {
        const s = new PassThrough();
        const pending = readFrame(s,{timeoutMs:25});
        if (input) s.write(input);
        await assert.rejects(pending);
        s.destroy();
    }
});

test('guard server exposes only a boolean, never verifier diagnostics', async () => {
    for (const [verify,expected] of [
        [async t => {assert.deepEqual(t,target);return true;},'OK\n'],
        [async () => false,'DENIED\n'],
        [async () => {throw Error('internal details');},'DENIED\n'],
        [async () => 'true','DENIED\n']
    ]) {
        const s = new PassThrough();
        const result = serveGuard(s,verify);
        s.write(frame);
        assert.equal(await result,expected);
        s.destroy();
    }
    const s = new PassThrough();
    const result = serveGuard(s,async () => assert.fail('invalid request reached verifier'));
    s.write('unknown\n');
    assert.equal(await result,'DENIED\n');
    s.destroy();
});

test('guard client requires root-owned socket with exact transport group and mode', () => {
    const valid = {isSocket:()=>true,uid:0,gid:123,mode:0o140660};
    assert.doesNotThrow(() => assertSocket('/test',{gid:123,stat:()=>valid}));
    for (const bad of [{uid:1},{gid:2},{mode:0o140666},{mode:0o140600},{isSocket:()=>false}]) {
        assert.throws(() => assertSocket('/test',{gid:123,stat:()=>({...valid,...bad})}));
    }
});

async function fixture(t, respond) {
    const dir = await mkdtemp(join(tmpdir(),'mkm-gateway-guard-'));
    const path = join(dir,'guard.sock');
    const sockets = new Set();
    const server = net.createServer(s => {
        sockets.add(s);
        s.on('error',()=>{});
        s.once('close',()=>sockets.delete(s));
        void respond(s);
    });
    const listening = once(server,'listening');
    server.listen(path);
    await listening;
    t.after(async () => {
        for (const s of sockets) s.destroy();
        await new Promise(resolve => server.close(resolve));
        await rm(dir,{recursive:true,force:true});
    });
    // Socket metadata is tested separately; fixture uses its own Unix socket.
    return createGuardClient({socketPath:path,checkSocket:()=>{},timeoutMs:100});
}

test('guard client and server exchange a real private Unix socket frame', async t => {
    const client = await fixture(t,async s => s.end(await serveGuard(s,async value =>
        value.host === target.host && value.wgPublicKey === target.wgPublicKey)));
    assert.equal(await client.verifyPeer(target),true);
    assert.equal(await client.verifyPeer({...target,host:'10.10.0.5'}),false);
});

test('guard client fails closed on missing socket, wrong reply, timeout and socket metadata', async t => {
    for (const reply of ['OK\nextra','YES\n','DENIED\n',null]) {
        const client = await fixture(t,async s => {
            try {await readFrame(s);if (reply !== null) s.end(reply);} catch {}
        });
        assert.equal(await client.verifyPeer(target),false);
    }
    const missing = createGuardClient({socketPath:'/nonexistent/mkm-guard.sock',checkSocket:()=>{}});
    assert.equal(await missing.verifyPeer(target),false);
    const rejected = createGuardClient({checkSocket:()=>{throw Error('wrong owner');},
        connect:()=>assert.fail('unexpected socket connection')});
    assert.equal(await rejected.verifyPeer(target),false);
});

test('privileged guard requires non-root, NoNewPrivileges and only CAP_NET_ADMIN', () => {
    const status = 'NoNewPrivs:\t1\n'+['CapInh','CapPrm','CapEff','CapBnd','CapAmb']
        .map(x=>x+':\t0000000000001000').join('\n');
    assert.doesNotThrow(()=>assertGuardPrivileges(status,1001,1001));
    for (const [s,uid,euid] of [
        [status,0,0],[status,1001,0],[status.replace('NoNewPrivs:\t1','NoNewPrivs:\t0'),1001,1001],
        [status.replace('CapEff:\t0000000000001000','CapEff:\t0000000000000000'),1001,1001],
        [status.replace('CapBnd:\t0000000000001000','CapBnd:\t0000000000001001'),1001,1001],
        [status.replace('CapAmb','Unknown'),1001,1001]
    ]) assert.throws(()=>assertGuardPrivileges(s,uid,euid));
});

test('guard executable is disabled by default and returns no diagnostics', () => {
    const r = spawnSync(process.execPath,[resolve(__dirname,'../../scripts/administrative-gateway-guard.js')],
        {encoding:'utf8',env:{PATH:'/usr/bin:/bin'},timeout:3000});
    assert.equal(r.status,1);
    assert.equal(r.stdout,'DENIED\n');
    assert.equal(r.stderr,'');
});
