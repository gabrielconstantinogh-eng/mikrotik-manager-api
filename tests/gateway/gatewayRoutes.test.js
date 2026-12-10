'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');
const jwt = require('@fastify/jwt');
const rateLimit = require('@fastify/rate-limit');
const gatewayRoutes = require('../../src/modules/gateway/gatewayRoutes');
const { createGatewayService, ISSUE_SQL } = require('../../src/modules/gateway/gatewayService');
const { hashGatewayTicket } = require('../../src/modules/gateway/gatewayContract');

const expiresAt = '2026-12-10T15:00:00.000Z';
const receipt = { id: '1', expiresAt, host: 'discard', password: 'discard' };
const good = { equipmentId: '3', protocol: 'winbox' };

async function fixture(t, query) {
    const app = Fastify();
    t.after(() => app.close());
    await app.register(jwt, { secret: 'test-only-'.repeat(8) });
    await app.register(rateLimit, { global: false });
    app.decorate('authenticate', async (req, reply) => {
        try {
            await req.jwtVerify();
            if (req.user.sid === '999') return reply.code(401).send({ error: 'revoked' });
        } catch {
            return reply.code(401).send({ error: 'unauthorized' });
        }
    });
    await app.register(gatewayRoutes, { pool: { query } });
    const token = (sub = '1', sid = '2') => app.jwt.sign({ sub, sid });
    const ask = (payload, auth = token(), extra = {}) => app.inject({
        method: 'POST', url: '/gateway/tickets', payload,
        headers: auth ? { authorization: 'Bearer ' + auth } : {}, ...extra
    });
    return { app, ask, token };
}

test('service sends only bound IDs, protocol and ticket digest; projects receipt', async () => {
    const calls = [];
    const svc = createGatewayService({ query: async (...args) => {
        calls.push(args);
        return { rowCount: 1, rows: [{ receipt }] };
    } });
    const result = await svc.issue(good, { sub: '1', sid: '2' });
    assert.deepEqual(Object.keys(result).sort(), ['expiresAt', 'id', 'ticket']);
    assert.equal(result.id, '1');
    assert.equal(result.expiresAt, expiresAt);
    assert.deepEqual(calls, [[ISSUE_SQL, ['1', '2', '3', 'winbox', hashGatewayTicket(result.ticket)]]]);
    await assert.rejects(svc.issue({ ...good, host: '127.0.0.1' }, { sub: '1', sid: '2' }));
    await assert.rejects(svc.issue(good, { sub: '1' }));
    assert.equal(calls.length, 1);
});

test('route requires verified JWT/session and refuses arbitrary destinations and malformed IDs', async t => {
    const calls = [];
    const { ask, token } = await fixture(t, async (...args) => {
        calls.push(args);
        return { rowCount: 1, rows: [{ receipt }] };
    });
    assert.equal((await ask(good, null)).statusCode, 401);
    assert.equal((await ask(good, 'invalid')).statusCode, 401);
    assert.equal((await ask(good, token('1', '999'))).statusCode, 401);
    assert.equal((await ask(good, token('1', '01'))).statusCode, 401);
    for (const payload of [
        { ...good, host: '127.0.0.1' }, { ...good, port: 22 }, { ...good, userId: '2' },
        { ...good, equipmentId: 3 }, { ...good, protocol: 'http' },
        { equipmentId: '9223372036854775808', protocol: 'ssh' }
    ]) {
        const res = await ask(payload);
        assert.equal(res.statusCode, 400);
        assert.equal(res.headers['cache-control'], 'no-store');
    }
    assert.equal(calls.length, 0);
});

test('route returns one secret to authenticated caller without target or credentials', async t => {
    const calls = [];
    const { ask, token, app } = await fixture(t, async (...args) => {
        calls.push(args);
        return { rowCount: 1, rows: [{ receipt }] };
    });
    const res = await ask(good, token('7', '8'));
    assert.equal(res.statusCode, 201);
    assert.equal(res.headers['cache-control'], 'no-store');
    const body = res.json();
    assert.deepEqual(Object.keys(body).sort(), ['expiresAt', 'id', 'ticket']);
    assert.deepEqual(calls[0][1], ['7', '8', '3', 'winbox', hashGatewayTicket(body.ticket)]);
    assert.equal((await app.inject({ method: 'POST', url: '/gateway/claim', payload: {} })).statusCode, 404);
    assert.equal((await app.inject({ method: 'GET', url: '/gateway/tickets' })).statusCode, 404);
});

test('route denies ineligible requests and fails closed without exposing DB errors', async t => {
    let n = 0;
    const { ask } = await fixture(t, async () => {
        n++;
        if (n === 1) return { rowCount: 1, rows: [{ receipt: null }] };
        if (n === 2) throw new Error('private database diagnostics');
        return { rowCount: 1, rows: [{ receipt: { id: '1', expiresAt: 'broken' } }] };
    });
    const denied = await ask(good);
    assert.equal(denied.statusCode, 403);
    assert.deepEqual(denied.json(), { error: 'GATEWAY_DENIED' });
    for (let i = 0; i < 2; i++) {
        const res = await ask(good);
        assert.equal(res.statusCode, 503);
        assert.deepEqual(res.json(), { error: 'GATEWAY_UNAVAILABLE' });
        assert.equal(res.headers['cache-control'], 'no-store');
    }
});

test('route caps ticket issuance and does not call DB after rate limit', async t => {
    let calls = 0;
    const { ask, token } = await fixture(t, async () => {
        calls++;
        return { rowCount: 1, rows: [{ receipt }] };
    });
    for (let i = 0; i < 10; i++) assert.equal((await ask(good)).statusCode, 201);
    assert.equal((await ask(good)).statusCode, 429);
    assert.equal(calls, 10);
    assert.equal((await ask(good, token('9', '10'))).statusCode, 201);
    assert.equal(calls, 11);
});

test('SSH ticket returns only the verified public fingerprint in addition to the usual receipt', async t => {
    const pin = 'SHA256:' + 'A'.repeat(43);
    const calls = [];
    const { ask } = await fixture(t, async (...args) => {
        calls.push(args);
        return { rowCount: 1, rows: [{ receipt: { ...receipt, sshFingerprint: pin,
            privateKey: 'discard', username: 'discard', port: 22 } }] };
    });
    const res = await ask({equipmentId:'3', protocol:'ssh'});
    assert.equal(res.statusCode, 201);
    assert.equal(res.headers['cache-control'], 'no-store');
    const body = res.json();
    assert.deepEqual(Object.keys(body).sort(), ['expiresAt','id','sshFingerprint','ticket']);
    assert.equal(body.sshFingerprint,pin);
    assert.deepEqual(calls[0][1], ['1','2','3','ssh',hashGatewayTicket(body.ticket)]);
    const winbox = await ask(good);
    assert.equal(winbox.statusCode,201);
    assert.deepEqual(Object.keys(winbox.json()).sort(), ['expiresAt','id','ticket']);
});

test('SSH ticket fails closed when the public fingerprint is absent or malformed', async t => {
    const pins = [undefined,null,'SHA256:'+'A'.repeat(42)+'B','SHA256:'+'A'.repeat(43)+'=','unknown'];
    let n = 0;
    const { ask } = await fixture(t, async () => ({
        rowCount:1,rows:[{receipt:{...receipt,sshFingerprint:pins[n++]}}]
    }));
    for(const _ of pins) {
        const res = await ask({equipmentId:'3',protocol:'ssh'});
        assert.equal(res.statusCode,503);
        assert.deepEqual(res.json(),{error:'GATEWAY_UNAVAILABLE'});
    }
    assert.equal(n,pins.length);
});
