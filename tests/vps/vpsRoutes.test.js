const { test } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const Fastify = require('fastify');
const rateLimit = require('@fastify/rate-limit');
const vpsRoutes = require('../../src/modules/vps/vpsRoutes');

async function setup(t, { operators = '42, 84', collect } = {}) {
    const previousOperators = process.env.VPS_STATUS_USER_IDS;
    process.env.VPS_STATUS_USER_IDS = operators;
    t.after(() => {
        if (previousOperators === undefined) delete process.env.VPS_STATUS_USER_IDS;
        else process.env.VPS_STATUS_USER_IDS = previousOperators;
    });

    const app = Fastify();
    t.after(() => app.close());
    app.decorate('authenticate', async (request, reply) => {
        const authorization = request.headers.authorization;
        if (!authorization) return reply.code(401).send({ error: 'Sessão inválida.' });
        request.user = { sub: authorization.slice('Bearer '.length) };
    });
    await app.register(rateLimit, { global: false });

    const snapshot = { sampledAt: '2026-12-07T12:00:00.000Z', uptimeSeconds: 120 };
    const collector = t.mock.fn(collect ?? (async () => snapshot));
    await app.register(vpsRoutes, { collect: collector });
    await app.ready();

    const getStatus = (userId) => app.inject({
        method: 'GET',
        url: '/vps/status',
        headers: userId ? { authorization: `Bearer ${userId}` } : {}
    });
    return { getStatus, collector, snapshot };
}

test('GET /vps/status returns 401 without authentication', async (t) => {
    const { getStatus, collector } = await setup(t);
    assert.equal((await getStatus()).statusCode, 401);
    assert.equal(collector.mock.callCount(), 0);
});

test('GET /vps/status returns 403 for an unauthorized user even with a cached snapshot', async (t) => {
    const { getStatus, collector } = await setup(t);
    assert.equal((await getStatus('42')).statusCode, 200);
    assert.equal((await getStatus('99')).statusCode, 403);
    assert.equal(collector.mock.callCount(), 1);
});

test('GET /vps/status returns the snapshot to an authorized user', async (t) => {
    const { getStatus, snapshot, collector } = await setup(t);
    const response = await getStatus('84');

    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.deepEqual(response.json(), snapshot);
    assert.equal(collector.mock.callCount(), 1);
});

test('GET /vps/status denies access when VPS_STATUS_USER_IDS is empty', async (t) => {
    const { getStatus, collector } = await setup(t, { operators: '' });
    assert.equal((await getStatus('42')).statusCode, 403);
    assert.equal(collector.mock.callCount(), 0);
});

test('GET /vps/status refreshes the snapshot at the five-second boundary', async (t) => {
    let now = 100;
    t.mock.method(performance, 'now', () => now);
    let sample = 0;
    const { getStatus, collector } = await setup(t, {
        collect: async () => ({ uptimeSeconds: ++sample })
    });

    assert.deepEqual((await getStatus('42')).json(), { uptimeSeconds: 1 });

    now += 4999;
    assert.deepEqual((await getStatus('42')).json(), { uptimeSeconds: 1 });
    assert.equal(collector.mock.callCount(), 1);

    now += 1;
    assert.deepEqual((await getStatus('42')).json(), { uptimeSeconds: 2 });
    assert.equal(collector.mock.callCount(), 2);
});

test('GET /vps/status shares an unfinished collection between simultaneous requests', {
    timeout: 2000
}, async (t) => {
    const started = Promise.withResolvers();
    const sample = Promise.withResolvers();
    const { getStatus, collector } = await setup(t, {
        collect: () => {
            started.resolve();
            return sample.promise;
        }
    });

    const first = getStatus('42');
    await started.promise;

    // Release the sample only after the second handler checks the cache.
    t.mock.method(performance, 'now', () => {
        sample.resolve({ uptimeSeconds: 120 });
        return 100;
    });
    const second = getStatus('84');

    for (const response of await Promise.all([first, second])) {
        assert.equal(response.statusCode, 200);
        assert.deepEqual(response.json(), { uptimeSeconds: 120 });
    }
    assert.equal(collector.mock.callCount(), 1);
});

test('GET /vps/status limits each account to 30 requests per minute', async (t) => {
    const { getStatus, collector } = await setup(t);

    for (let count = 0; count < 30; count++) {
        assert.equal((await getStatus('42')).statusCode, 200);
    }
    assert.equal((await getStatus('42')).statusCode, 429);
    assert.equal((await getStatus('84')).statusCode, 200);
    assert.equal(collector.mock.callCount(), 1);
});
