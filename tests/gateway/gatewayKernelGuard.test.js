'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assertExclusivePeer, assertRoute, assertNamespace, createKernelGuard } =
    require('../../src/modules/gateway/gatewayKernelGuard');

const pub = n => Buffer.alloc(32,n).toString('base64');
const hub = pub(1), peer = pub(2), other = pub(3), host = '10.10.0.4';
const target = { host, wgPublicKey: peer };
const raw = peer + '\t' + host + '/32\n';
const route = { dst: host, dev: 'mkm-hub', prefsrc: '10.10.0.1', flags: [] };

test('kernel guard accepts only exact exclusive /32 peer', () => {
    assert.doesNotThrow(() => assertExclusivePeer(raw + other + '\t10.10.0.5/32\n', peer, host));
    for (const invalid of [
        '', other + ' ' + host + '/32', peer + ' 10.10.0.5/32',
        peer + ' 10.10.0.0/24', peer + ' ' + host + '/32, 10.10.0.5/32',
        peer + ' (none)', raw + other + ' 10.10.0.0/24',
        raw + other + ' 0.0.0.0/0', raw + peer + ' ' + host + '/32',
        raw + other + ' invalid'
    ]) assert.throws(() => assertExclusivePeer(invalid, peer, host));
});

test('kernel guard denies wrong routing interface, source, next hop or ambiguous route', () => {
    assert.doesNotThrow(() => assertRoute(JSON.stringify([route]), host));
    for (const bad of [
        { dev: 'eth0' }, { prefsrc: '10.10.0.2' }, { dst: '10.10.0.5' },
        { type: 'blackhole' }, { gateway: '10.10.0.2' }, { table: 100 },
        { multipath: [] }, { nhid: 1 }, { encap: {} }, { nexthops: [] }
    ]) assert.throws(() => assertRoute(JSON.stringify([{ ...route, ...bad }]), host));
    for (const invalid of ['not json', '[]', JSON.stringify([route, route])]) {
        assert.throws(() => assertRoute(invalid, host));
    }
});

test('namespace identity must match device and inode', () => {
    assert.doesNotThrow(() => assertNamespace('/expected', () => ({ dev: 1, ino: 2 })));
    for (const mismatch of [{ dev: 2, ino: 2 }, { dev: 1, ino: 3 }]) {
        assert.throws(() => assertNamespace('/expected', p =>
            p === '/expected' ? mismatch : { dev: 1, ino: 2 }));
    }
    assert.throws(() => assertNamespace('/expected', () => { throw Error('missing'); }));
});

function fixture({ interfaces = 'mkm-hub', keys = [hub, hub], peers = raw,
    routes = JSON.stringify([route]), stat = () => ({ dev: 1, ino: 2 }) } = {}) {
    const calls = [];
    let index = 0;
    const guard = createKernelGuard({ hubPublicKey: hub, stat,
        run: async (file,args) => {
            calls.push([file,...args]);
            if (file === '/usr/bin/wg') {
                if (args.join(' ') === 'show interfaces') return interfaces;
                if (args.join(' ') === 'show mkm-hub public-key') return keys[index++];
                if (args.join(' ') === 'show mkm-hub allowed-ips') return peers;
            }
            if (file === '/usr/sbin/ip' && args.join(' ') === '-j -4 route get '+host) return routes;
            throw Error('unexpected command');
        }
    });
    return { guard, calls };
}

test('kernel guard uses only fixed read-only inspection commands', async () => {
    const { guard, calls } = fixture();
    assert.equal(await guard.verifyPeer(target), true);
    assert.deepEqual(calls, [
        ['/usr/bin/wg','show','interfaces'],
        ['/usr/bin/wg','show','mkm-hub','public-key'],
        ['/usr/bin/wg','show','mkm-hub','allowed-ips'],
        ['/usr/sbin/ip','-j','-4','route','get',host],
        ['/usr/bin/wg','show','mkm-hub','public-key']
    ]);
});

test('kernel guard fails closed for namespace, hub, peer or route mismatch', async () => {
    for (const options of [
        { interfaces: 'mkm-hub wg0' }, { interfaces: 'wg0' },
        { keys: [other, hub] }, { keys: [hub, other] },
        { peers: other + ' ' + host + '/32' },
        { routes: JSON.stringify([{ ...route, dev: 'lo' }]) },
        { stat: p => ({ dev: 1, ino: p === '/proc/self/ns/net' ? 1 : 2 }) }
    ]) assert.equal(await fixture(options).guard.verifyPeer(target), false);
    const { guard, calls } = fixture();
    for (const bad of [{ host: '127.0.0.1', wgPublicKey: peer },
        { host, wgPublicKey: hub }, { host, wgPublicKey: 'bad' }]) {
        assert.equal(await guard.verifyPeer(bad), false);
    }
    assert.equal(calls.length, 0);
});

test('kernel command failure denies access without exposing diagnostics', async () => {
    const guard = createKernelGuard({ hubPublicKey: hub, stat: () => ({ dev:1, ino:1 }),
        run: async () => { throw Error('private diagnostic'); } });
    assert.equal(await guard.verifyPeer(target), false);
});
