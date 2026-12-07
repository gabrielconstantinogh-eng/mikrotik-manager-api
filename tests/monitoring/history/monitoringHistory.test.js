
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');

const {
    buildHistoryQuery
} = require(
    '../../../src/modules/monitoring/history/monitoringHistoryRepository'
);

const {
    normalizeHistoryQuery,
    normalizePoint,
    createMonitoringHistoryService
} = require(
    '../../../src/modules/monitoring/history/monitoringHistoryService'
);

const monitoringRoutes = require(
    '../../../src/modules/monitoring/routes/monitoringRoutes'
);

const NOW = new Date(
    '2026-12-07T12:00:00.000Z'
);

const QUERY = {
    metric: 'cpu_load',

    from: '2026-12-07T10:00:00Z',
    to: '2026-12-07T11:00:00Z',

    resolution: '5m'
};

function normalize(overrides = {}, id = '42') {
    return normalizeHistoryQuery(
        id,
        { ...QUERY, ...overrides },
        NOW
    );
}


// 1. Consulta de equipamento

test('Normaliza consulta histórica de recursos', () => {
    const result = normalize();

    assert.equal(result.scope, 'equipment');
    assert.equal(result.unit, 'percent');
    assert.equal(result.resolutionSeconds, 300);
    assert.equal(result.interfaceId, null);
    assert.equal(result.peerId, null);
});


// 2. Métricas e escopos

test('Exige identificação compatível com a métrica', () => {
    const link = normalize({
        metric: 'rx_rate',
        interface_id: '8'
    });

    assert.equal(link.scope, 'interface');

    const peer = normalize({
        metric: 'wireguard_rx_rate',
        interface_id: '9',
        peer_id: '1'
    });

    assert.equal(peer.scope, 'peer');

    for (const query of [
        { metric: 'private_key' },

        { metric: 'rx_rate' },

        {
            metric: 'cpu_load',
            interface_id: '8'
        },

        {
            metric: 'wireguard_rx_rate',
            peer_id: '1'
        },

        {
            metric: 'rx_rate',
            interface_id: '8',
            peer_id: '1'
        },

        {
            metric: 'rx_rate',
            interface_id: '9223372036854775808'
        }
    ]) {
        assert.throws(
            () => normalize(query),
            { code: 'INVALID_HISTORY_QUERY' }
        );
    }
});


// 3. Datas e limites

test('Rejeita datas inválidas, períodos invertidos e futuros', () => {
    for (const query of [
        { from: 'invalid' },

        { from: '2026-02-30T10:00:00Z' },

        { from: '2026-12-07T11:00:00Z' },

        { to: '2026-12-08T11:00:00Z' }
    ]) {
        assert.throws(
            () => normalize(query),
            { code: 'INVALID_HISTORY_QUERY' }
        );
    }
});


// 4. Retenção e tamanho da consulta

test('Respeita resolução, retenção e período máximo', () => {
    for (const query of [
        { resolution: 'invalid' },

        {
            resolution: 'raw',
            from: '2026-11-29T10:00:00Z',
            to: '2026-11-29T11:00:00Z'
        },

        {
            resolution: 'raw',
            from: '2026-12-05T10:00:00Z'
        },

        {
            resolution: '5m',
            from: '2026-08-01T10:00:00Z',
            to: '2026-08-01T11:00:00Z'
        }
    ]) {
        assert.throws(
            () => normalize(query),
            { code: 'INVALID_HISTORY_QUERY' }
        );
    }
});


// 5. Alinhamento de buckets

test('Exige alinhamento temporal para consultas consolidadas', () => {
    assert.throws(
        () => normalize({
            from: '2026-12-07T10:02:00Z'
        }),
        { code: 'INVALID_HISTORY_QUERY' }
    );

    assert.throws(
        () => normalize({
            resolution: '1h',
            to: '2026-12-07T10:30:00Z'
        }),
        { code: 'INVALID_HISTORY_QUERY' }
    );

    const raw = normalize({
        resolution: 'raw',
        from: '2026-12-07T10:02:00Z'
    });

    assert.equal(raw.resolutionSeconds, 0);
});


// 6. Média ponderada

test('Calcula média histórica ponderada por amostras', () => {
    const point = normalizePoint({
        timestamp: QUERY.from,

        sample_count: '10',

        value_sum: 260,
        value_min: 10,
        value_max: 30
    });

    assert.equal(point.value, 26);
    assert.equal(point.min, 10);
    assert.equal(point.max, 30);
    assert.equal(point.sample_count, 10);
});


// 7. Fontes e escopos SQL

test('Mantém métricas brutas, interfaces e peers separados', () => {
    const raw = buildHistoryQuery(
        0,
        'equipment'
    );

    assert.doesNotMatch(
        raw,
        /monitoring_metric_rollups/
    );

    const aggregated = buildHistoryQuery(
        3600,
        'peer'
    );

    assert.match(aggregated, /UNION ALL/);
    assert.match(aggregated, /monitoring_metric_rollups/);

    assert.match(
        aggregated,
        /SUM\(sample_count\)/
    );

    assert.match(
        aggregated,
        /m\.peer_id = \$3::BIGINT/
    );

    assert.throws(
        () => buildHistoryQuery(999, 'peer')
    );
});


// Harness HTTP sem acesso à rede ou ao PostgreSQL.

async function createApp(t, repository) {
    const pool = require(
        '../../../src/config/database'
    );

    const realCalls = [];

    for (const method of ['query', 'connect']) {
        t.mock.method(pool, method, async () => {
            realCalls.push(method);
            throw new Error('UNEXPECTED_DATABASE_ACCESS');
        });
    }

    const calls = [];

    const historyService =
        createMonitoringHistoryService(
            repository ?? {
                async readSeries(id, options) {
                    calls.push({ id, options });

                    return {
                        found: id === '42',
                        points: []
                    };
                }
            },
            () => NOW
        );

    const app = Fastify({ logger: false });

    t.after(async () => {
        await app.close();
        assert.deepEqual(realCalls, []);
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

    await app.register(monitoringRoutes, {
        historyService
    });

    await app.ready();

    return {
        calls,

        get(id, query = QUERY, authenticated = true) {
            const params =
                new URLSearchParams(query);

            return app.inject({
                method: 'GET',

                url:
                    `/monitoring/equipments/${id}/metrics?${params}`,

                headers: authenticated
                    ? {
                        authorization:
                            'Bearer test-token'
                    }
                    : {}
            });
        }
    };
}


// 8. Autenticação

test('Protege histórico contra acesso não autenticado', async t => {
    const h = await createApp(t);

    const response = await h.get(
        '42',
        QUERY,
        false
    );

    assert.equal(response.statusCode, 401);
    assert.deepEqual(h.calls, []);
});


// 9. Séries vazias e inexistentes

test('Diferencia série vazia de equipamento inexistente', async t => {
    const h = await createApp(t);

    const empty = await h.get('42');

    assert.equal(empty.statusCode, 200);
    assert.equal(empty.json().point_count, 0);
    assert.deepEqual(empty.json().points, []);

    const missing = await h.get('99');

    assert.equal(missing.statusCode, 404);
});


// 10. Validação HTTP

test('Retorna HTTP 400 para consulta histórica inválida', async t => {
    const h = await createApp(t);

    for (const query of [
        { ...QUERY, metric: 'invalid' },

        { ...QUERY, resolution: '10m' },

        { ...QUERY, metric: 'rx_rate' }
    ]) {
        const response = await h.get(
            '42',
            query
        );

        assert.equal(response.statusCode, 400);
    }

    assert.deepEqual(h.calls, []);
});


// 11. Limite de pontos

test('Não retorna séries acima do limite máximo', async () => {
    const service =
        createMonitoringHistoryService(
            {
                async readSeries() {
                    return {
                        found: true,
                        points: new Array(10001)
                    };
                }
            },
            () => NOW
        );

    await assert.rejects(
        service.getHistory('42', QUERY),
        { code: 'INVALID_HISTORY_QUERY' }
    );
});