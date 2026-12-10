'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createGatewayBroker } = require('../../src/modules/gateway/gatewayBroker');
const { createTransportRepository, validateTarget } = require('../../src/modules/gateway/gatewayTransportRepository');
const { parseHandshake, MAX_HANDSHAKE_BYTES } = require('../../src/modules/gateway/gatewayTransportProtocol');
const { issueGatewayTicket, hashGatewayTicket } = require('../../src/modules/gateway/gatewayContract');

const { ticket } = issueGatewayTicket();
const handshake = Buffer.from('MKM1 1 2 ' + ticket + '\n');
const target = (extra = {}) => ({
    id: '7', equipmentId: '3', reservationId: '4', host: '10.10.0.4',
    port: 8291, protocol: 'winbox', wgPublicKey: Buffer.alloc(32, 7).toString('base64'),
    sshFingerprint: null, deadlineAt: new Date(Date.now() + 60000).toISOString(), ...extra
});
async function waitFor(fn) {
    for (let i = 0; i < 200; i++) {
        if (fn()) return;
        await delay(10);
    }
    assert.fail('Condition timeout');
}
async function listen(server, address) {
    const ready = once(server, 'listening');
    server.listen(address);
    await ready;
}
async function fixture(t, options = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'mkm-gateway-unit-'));
    const ends = [], claims = [], dials = [], clients = new Set(), remote = new Set();
    let live = true, peer = true;
    const echo = net.createServer(socket => {
        remote.add(socket);
        socket.on('error', () => {});
        socket.once('close', () => remote.delete(socket));
        socket.pipe(socket);
    });
    const echoPath = join(dir, 'echo.sock');
    await listen(echo, echoPath);
    const repository = {
        async claim(req) { claims.push(req); return target(); },
        async live() { return live; },
        async end(id, reason) { ends.push([id, reason]); return true; },
        ...options.repository
    };
    const broker = createGatewayBroker({
        repository, verifyPeer: async () => peer,
        dial: dest => {
            dials.push(dest);
            const socket = net.connect(echoPath);
            options.decorateUpstream?.(socket);
            return socket;
        },
        handshakeMs: 1000, recheckMs: 30, checkTimeoutMs: 100,
        idleMs: 3000, lifetimeMs: 10000,
        ...options.broker
    });
    t.after(async () => {
        for (const socket of clients) socket.destroy();
        await broker.close();
        for (const socket of remote) socket.destroy();
        await new Promise(resolve => echo.close(resolve));
        await rm(dir, { recursive: true, force: true });
    });
    const path = join(dir, 'broker.sock');
    await listen(broker.server, path);
    async function open() {
        const socket = net.connect(path);
        const data = [];
        let closed = false;
        clients.add(socket);
        socket.on('error', () => {});
        socket.on('data', chunk => data.push(chunk));
        socket.once('close', () => { closed = true; clients.delete(socket); });
        await once(socket, 'connect');
        return { socket, text: () => Buffer.concat(data).toString(), closed: () => closed };
    }
    return { open, ends, claims, dials, remote, broker,
        deny: () => { live = false; }, changePeer: () => { peer = false; } };
}

test('private handshake accepts only actor, session and canonical ticket', () => {
    assert.deepEqual(parseHandshake(handshake), { actorId: '1', authSessionId: '2', ticket });
    for (const invalid of [
        Buffer.from('MKM1 01 2 ' + ticket + '\n'),
        Buffer.from('MKM1 1 2 ' + ticket + ' 10.10.0.4\n'),
        Buffer.from('MKM1 1 2 ' + ticket + '\r\n'),
        Buffer.concat([handshake, Buffer.from('data')]),
        Buffer.alloc(MAX_HANDSHAKE_BYTES + 1, 65),
        Buffer.from('MKM1 1 2 ' + 'a'.repeat(43) + '\n')
    ]) assert.throws(() => parseHandshake(invalid));
});

test('transport repository hashes ticket and validates destination, port and SSH pin', async () => {
    const calls = [];
    const dest = target();
    const repo = createTransportRepository({ async query(sql, args) {
        calls.push([sql, args]);
        if (sql.includes('_claim')) return { rowCount: 1, rows: [{ target: dest }] };
        if (sql.includes('_live')) return { rowCount: 1, rows: [{ allowed: true }] };
        return { rowCount: 1, rows: [{ ended: true }] };
    } });
    assert.deepEqual(await repo.claim({ actorId: '1', authSessionId: '2', ticket }), dest);
    assert.deepEqual(calls[0][1], ['1', '2', hashGatewayTicket(ticket)]);
    assert.equal(await repo.live('7'), true);
    assert.equal(await repo.end('7', 'closed'), true);
    for (const bad of [
        { host: '127.0.0.1' }, { host: '10.10.0.1' }, { host: '10.10.0.255' },
        { port: 22 }, { protocol: 'http' }, { wgPublicKey: 'invalid' },
        { protocol: 'ssh', port: 22, sshFingerprint: null }, { deadlineAt: 'invalid' }
    ]) assert.throws(() => validateTarget(target(bad)));
});

test('broker requires all security dependencies and bounded limits', () => {
    assert.throws(() => createGatewayBroker());
    const options = { repository: { claim() {}, live() {}, end() {} }, verifyPeer() {}, dial() {} };
    assert.throws(() => createGatewayBroker({ ...options, maxSessions: 1000 }));
    assert.throws(() => createGatewayBroker({ ...options, lifetimeMs: Infinity }));
});

test('broker streams binary bytes only after claim and verification; logout closes both sockets', { timeout: 7000 }, async t => {
    const f = await fixture(t);
    const c = await f.open();
    c.socket.write(handshake.subarray(0, 10));
    c.socket.write(handshake.subarray(10));
    await waitFor(() => c.text() === 'OK\n');
    assert.equal(f.claims.length, 1);
    assert.equal(f.dials.length, 1);
    c.socket.write('hello\u0000gateway');
    await waitFor(() => c.text() === 'OK\nhello\u0000gateway');
    f.deny();
    await waitFor(() => c.closed() && f.remote.size === 0 && f.ends.length === 1);
    assert.deepEqual(f.ends, [['7', 'revoked']]);
});

test('invalid handshake, denied claim and peer mismatch do not dial', { timeout: 7000 }, async t => {
    const f = await fixture(t);
    const a = await f.open();
    a.socket.write(Buffer.concat([handshake, Buffer.from('early data')]));
    await waitFor(a.closed);
    assert.equal(f.claims.length, 0);
    f.changePeer();
    const b = await f.open();
    b.socket.write(handshake);
    await waitFor(() => b.closed() && f.ends.length === 1);
    assert.equal(f.dials.length, 0);
    assert.deepEqual(f.ends, [['7', 'revoked']]);
    const denied = await fixture(t, { repository: { claim: async () => null } });
    const c = await denied.open();
    c.socket.write(handshake);
    await waitFor(c.closed);
    assert.equal(denied.dials.length, 0);
});

test('late claim after client disconnect is recorded without opening connection', { timeout: 7000 }, async t => {
    let resolveClaim, started = false;
    const f = await fixture(t, { repository: {
        claim: async () => { started = true; return new Promise(resolve => { resolveClaim = resolve; }); }
    } });
    const c = await f.open();
    c.socket.write(handshake);
    await waitFor(() => started);
    c.socket.destroy();
    await waitFor(c.closed);
    // Give the broker the disconnect before the delayed DB response.
    await delay(30);
    resolveClaim(target());
    await waitFor(() => f.ends.length === 1);
    assert.equal(f.dials.length, 0);
    assert.deepEqual(f.ends, [['7', 'closed']]);
});

test('peer identity change and a stalled DB check close an established stream', { timeout: 7000 }, async t => {
    const f = await fixture(t);
    const c = await f.open();
    c.socket.write(handshake);
    await waitFor(() => c.text() === 'OK\n');
    f.changePeer();
    await waitFor(() => c.closed() && f.ends.length === 1);
    assert.deepEqual(f.ends, [['7', 'revoked']]);
    let stall = false;
    const g = await fixture(t, { repository: { live: async () => stall ? new Promise(() => {}) : true } });
    const d = await g.open();
    d.socket.write(handshake);
    await waitFor(() => d.text() === 'OK\n');
    stall = true;
    await waitFor(() => d.closed() && g.ends.length === 1);
    assert.deepEqual(g.ends, [['7', 'transport_error']]);
});

test('idle and hard deadline close sockets with distinct receipts', { timeout: 7000 }, async t => {
    for (const [limits, expected] of [
        [{ idleMs: 150 }, 'idle'], [{ lifetimeMs: 150 }, 'expired']
    ]) {
        const f = await fixture(t, { broker: limits });
        const c = await f.open();
        c.socket.write(handshake);
        await waitFor(() => c.closed() && f.ends.length === 1);
        assert.deepEqual(f.ends, [['7', expected]]);
    }
});

test('capacity, incomplete handshake and shutdown are bounded', { timeout: 7000 }, async t => {
    const f = await fixture(t, { broker: { maxSessions: 1, handshakeMs: 300 } });
    const a = await f.open();
    a.socket.write('MKM1 ');
    const b = await f.open();
    await waitFor(b.closed);
    await waitFor(a.closed);
    assert.equal(f.claims.length, 0);
    const c = await f.open();
    c.socket.write(handshake);
    await waitFor(() => c.text() === 'OK\n');
    await f.broker.close();
    await waitFor(() => c.closed() && f.ends.length === 1);
    assert.deepEqual(f.ends, [['7', 'shutdown']]);
});

test('broker retains SQL fence until both local close events, even during shutdown', { timeout: 7000 }, async t => {
    let closeIntercepted = false, closeDelivered = false, deliverClose;
    const f = await fixture(t, {
        decorateUpstream(socket) {
            const emit = socket.emit;
            socket.emit = function(event, ...args) {
                if (event === 'close' && !closeIntercepted) {
                    closeIntercepted = true;
                    deliverClose = () => {
                        if (closeDelivered) return;
                        closeDelivered = true;
                        emit.call(this,event,...args);
                    };
                    // Fail-safe for test cleanup even if an assertion throws.
                    setTimeout(deliverClose,500).unref();
                    return true;
                }
                return emit.call(this,event,...args);
            };
        }
    });
    const c = await f.open();
    c.socket.write(handshake);
    await waitFor(() => c.text() === 'OK\n');
    let drained = false;
    const closing = f.broker.close().then(() => { drained = true; });
    try {
        await waitFor(() => c.closed() && closeIntercepted);
        assert.equal(f.ends.length,0,'receipt before upstream close event');
        assert.equal(drained,false,'shutdown completed before closure');
    } finally { deliverClose?.(); }
    await closing;
    assert.equal(closeDelivered,true);
    assert.deepEqual(f.ends,[['7','shutdown']]);
});

test('broker shutdown drains the closure receipt before returning', { timeout: 7000 }, async t => {
    let receiptStarted = false, receiptFinished = false;
    const f = await fixture(t, { repository: {
        async end() {
            receiptStarted = true;
            await delay(100);
            receiptFinished = true;
            return true;
        }
    } });
    const c = await f.open();
    c.socket.write(handshake);
    await waitFor(() => c.text() === 'OK\n');
    await f.broker.close();
    assert.equal(receiptStarted,true);
    assert.equal(receiptFinished,true);
});
