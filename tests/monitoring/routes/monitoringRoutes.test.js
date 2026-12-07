
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');

const monitoringRoutes = require(
    '../../../src/modules/monitoring/routes/monitoringRoutes'
);

const {
    createMonitoringReadService,
    normalizeInterface,
    normalizeResourceMetric
} = require(
    '../../../src/modules/monitoring/read/monitoringReadService'
);

const NOW = '2026-12-07T01:15:38.000Z';

const EQUIPMENT = {
    equipment_id: '42',
    name: 'MIKROTIK-TESTE',
    configured: true,
    enabled: true,
    status: 'online',
    resource_interval_seconds: 30,
    interface_interval_seconds: 30,
    as_of: NOW
};

const INTERFACE = {
    interface_id: '8',
    name: 'ether1',
    type: 'ether',
    classification: 'wan_primary',
    running: true,
    disabled: false,
    present: true,
    alerts_enabled: true,
    rx_bytes: '18446744073709551615',
    tx_bytes: '2000',
    rx_errors: '0',
    tx_errors: '0',
    last_seen_at: NOW
};

async function createApp(t) {
    const pool = require(
        '../../../src/config/database'
    );

    const realCalls = [];

    for (const method of ['query', 'connect']) {
        t.mock.method(pool, method, async () => {
            realCalls.push(method);

            throw new Error(
                'UNEXPECTED_REAL_DATABASE_ACCESS'
            );
        });
    }

    const calls = [];

    const repository = {
        async getOverview(pagination) {
            calls.push(pagination);

            return {
                as_of: NOW,
                total: 1,
                counts: { online: 1 },
                items: [EQUIPMENT]
            };
        },

        async getEquipment(id) {
            calls.push(id);

            return id === '42'
                ? EQUIPMENT
                : null;
        },

        async getLatestResourceMetrics() {
            return [{
                metric_type: 'cpu_load',
                value: 5,
                unit: 'percent',
                collected_at: NOW
            }];
        },

        async listInterfaces() {
            return [INTERFACE];
        }
    };

    const service =
        createMonitoringReadService(repository);

    const app = Fastify({
        logger: false
    });

    t.after(async () => {
        await app.close();

        assert.deepEqual(
            realCalls,
            []
        );
    });

    app.decorate(
        'authenticate',
        async function (request, reply) {
            if (
                request.headers.authorization !==
                'Bearer test-token'
            ) {
                return reply.code(401).send({
                    error: 'Não autorizado.'
                });
            }
        }
    );

    await app.register(
        monitoringRoutes,
        { service }
    );

    await app.ready();

    async function get(url, authenticated = true) {
        return app.inject({
            method: 'GET',
            url,

            headers: authenticated
                ? {
                    authorization:
                        'Bearer test-token'
                }
                : {}
        });
    }

    return {
        get,
        calls
    };
}


test('Protege os três endpoints sem autenticação', async t => {
    const h = await createApp(t);

    for (const url of [
        '/monitoring/overview',
        '/monitoring/equipments/42',
        '/monitoring/equipments/42/interfaces'
    ]) {
        const response =
            await h.get(url, false);

        assert.equal(
            response.statusCode,
            401
        );
    }

    assert.deepEqual(h.calls, []);
});


test('Retorna resumo e equipamentos paginados', async t => {
    const h = await createApp(t);

    const response = await h.get(
        '/monitoring/overview'
    );

    assert.equal(response.statusCode, 200);

    const body = response.json();

    assert.equal(body.summary.total, 1);
    assert.equal(body.summary.online, 1);
    assert.equal(body.summary.offline, 0);
    assert.equal(body.summary.not_configured, 0);

    assert.equal(
        body.items[0].equipment_id,
        '42'
    );

    assert.equal(body.pagination.limit, 50);

    assert.equal(
        body.pagination.has_more,
        false
    );
});


test('Rejeita paginação fora dos limites', async t => {
    const h = await createApp(t);

    for (const query of [
        'limit=0',
        'limit=101',
        'offset=-1',
        'offset=10001'
    ]) {
        const response = await h.get(
            `/monitoring/overview?${query}`
        );

        assert.equal(
            response.statusCode,
            400
        );
    }

    assert.deepEqual(h.calls, []);
});


test('Retorna equipamento com métricas recentes', async t => {
    const h = await createApp(t);

    const response = await h.get(
        '/monitoring/equipments/42'
    );

    assert.equal(response.statusCode, 200);

    const body = response.json();

    assert.equal(body.equipment_id, '42');
    assert.equal(body.resources[0].value, 5);
    assert.equal(body.resources[0].fresh, true);
});


test('Retorna 404 para equipamento inexistente', async t => {
    const h = await createApp(t);

    for (const url of [
        '/monitoring/equipments/99',
        '/monitoring/equipments/99/interfaces'
    ]) {
        const response = await h.get(url);

        assert.equal(
            response.statusCode,
            404
        );
    }
});


test('Rejeita identificadores inválidos ou acima de BIGINT', async t => {
    const h = await createApp(t);

    for (const id of [
        'abc',
        '0',
        '-1',
        '9223372036854775808'
    ]) {
        const response = await h.get(
            `/monitoring/equipments/${id}`
        );

        assert.equal(
            response.statusCode,
            400
        );
    }

    assert.deepEqual(h.calls, []);
});


test('Retorna interfaces preservando contadores de 64 bits', async t => {
    const h = await createApp(t);

    const response = await h.get(
        '/monitoring/equipments/42/interfaces'
    );

    assert.equal(response.statusCode, 200);

    const item = response.json().items[0];

    assert.equal(
        item.operational_status,
        'up'
    );

    assert.equal(
        item.rx_bytes,
        '18446744073709551615'
    );

    assert.equal(item.fresh, true);
});


test('Não apresenta métricas antigas ou offline como atuais', () => {
    const metric = {
        metric_type: 'cpu_load',
        value: 5,
        unit: 'percent',
        collected_at: NOW
    };

    const offline = normalizeResourceMetric(
        metric,
        {
            ...EQUIPMENT,
            status: 'offline'
        }
    );

    assert.equal(offline.value, null);
    assert.equal(offline.fresh, false);

    const stale = normalizeResourceMetric(
        {
            ...metric,
            collected_at:
                '2026-12-07T00:00:00.000Z'
        },
        EQUIPMENT
    );

    assert.equal(stale.value, null);
    assert.equal(stale.fresh, false);
});


test('Interface desatualizada possui estado desconhecido', () => {
    const result = normalizeInterface(
        {
            ...INTERFACE,

            last_seen_at:
                '2026-12-07T00:00:00.000Z'
        },
        EQUIPMENT
    );

    assert.equal(
        result.operational_status,
        'unknown'
    );

    assert.equal(result.fresh, false);
    assert.equal(result.rx_bytes, null);
    assert.equal(result.last_known.running, true);
});