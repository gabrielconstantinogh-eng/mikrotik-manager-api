
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');

const {
    createMonitoringEventReadRepository
} = require(
    '../../../src/modules/monitoring/events/monitoringEventReadRepository'
);

const {
    normalizeEventQuery,
    normalizeEvent,
    createMonitoringEventReadService
} = require(
    '../../../src/modules/monitoring/events/monitoringEventReadService'
);

const monitoringRoutes = require(
    '../../../src/modules/monitoring/routes/monitoringRoutes'
);

const NOW = '2026-12-07T12:00:00.000Z';

const EVENT = {
    event_id: '1',
    equipment_id: '42',
    interface_id: null,

    equipment_name: 'MIKROTIK-TESTE',

    event_type: 'equipment_unreachable',
    severity: 'critical',

    message: 'Equipamento inacessível.',

    started_at:
        '2026-12-07T11:50:00.000Z',

    resolved_at: null,

    details: {}
};

const EMPTY_SUMMARY = {
    total: 0,
    open: 0,
    resolved: 0,
    critical_open: 0
};


// 1. Filtros padrão e paginação

test('Normaliza filtros padrão de incidentes', () => {
    const result = normalizeEventQuery();

    assert.equal(result.status, 'all');
    assert.equal(result.limit, 50);
    assert.equal(result.offset, 0);

    assert.equal(result.equipmentId, null);
    assert.equal(result.interfaceId, null);
    assert.equal(result.from, null);
    assert.equal(result.to, null);
});


// 2. Rejeição de parâmetros inválidos

test('Rejeita filtros e períodos inválidos', () => {
    for (const query of [
        { status: 'invalid' },
        { severity: 'invalid' },
        { event_type: 'invalid' },

        { equipment_id: 'abc' },

        {
            equipment_id:
                '9223372036854775808'
        },

        { interface_id: '8' },

        {
            equipment_id: '42',
            interface_id: '0'
        },

        {
            from: '2026-12-07T10:00:00Z'
        },

        {
            from: '2026-02-30T10:00:00Z',
            to: '2026-03-01T10:00:00Z'
        },

        {
            from: '2026-12-07T12:00:00Z',
            to: '2026-12-07T11:00:00Z'
        },

        {
            from: '2025-01-01T00:00:00Z',
            to: '2026-12-07T00:00:00Z'
        }
    ]) {
        assert.throws(
            () => normalizeEventQuery(query),
            { code: 'INVALID_EVENT_QUERY' }
        );
    }
});


// 3. Duração dos incidentes

test('Calcula duração de incidentes abertos e resolvidos', () => {
    const open = normalizeEvent(
        EVENT,
        NOW
    );

    assert.equal(open.status, 'open');
    assert.equal(open.duration_seconds, 600);

    const resolved = normalizeEvent(
        {
            ...EVENT,

            resolved_at:
                '2026-12-07T11:55:00.000Z'
        },
        NOW
    );

    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.duration_seconds, 300);
});


// 4. SQL parametrizado e sobreposição temporal

test('Consulta incidentes que se sobrepõem ao período', async () => {
    const repository =
        createMonitoringEventReadRepository({
            async query(sql, params) {
                assert.match(
                    sql,
                    /ev\.resolved_at > \$6::TIMESTAMPTZ/
                );

                assert.match(
                    sql,
                    /ev\.started_at < \$7::TIMESTAMPTZ/
                );

                assert.deepEqual(params, [
                    '42',
                    '8',
                    'open',
                    'critical',
                    'link_interface_down',
                    '2026-12-07T10:00:00.000Z',
                    '2026-12-07T11:00:00.000Z',
                    20,
                    0
                ]);

                return {
                    rows: [{
                        as_of: NOW,

                        summary: EMPTY_SUMMARY,

                        items: []
                    }]
                };
            }
        });

    await repository.listEvents(
        normalizeEventQuery({
            equipment_id: '42',
            interface_id: '8',

            status: 'open',
            severity: 'critical',

            event_type:
                'link_interface_down',

            from: '2026-12-07T10:00:00Z',
            to: '2026-12-07T11:00:00Z',

            limit: 20
        })
    );
});


// Harness HTTP isolado

async function createApp(t, options = {}) {
    const pool = require(
        '../../../src/config/database'
    );

    const realCalls = [];

    for (const method of ['query', 'connect']) {
        t.mock.method(pool, method, async () => {
            realCalls.push(method);

            throw new Error(
                'UNEXPECTED_DATABASE_ACCESS'
            );
        });
    }

    const calls = [];

    const service =
        createMonitoringEventReadService({
            async listEvents(filters) {
                calls.push(filters);

                if (options.fail) {
                    throw new Error(
                        'Detalhe interno do banco'
                    );
                }

                return {
                    as_of: NOW,

                    summary: options.empty
                        ? EMPTY_SUMMARY
                        : {
                            total: 2,
                            open: 1,
                            resolved: 1,
                            critical_open: 1
                        },

                    items: options.empty
                        ? []
                        : [EVENT]
                };
            }
        });

    const app = Fastify({
        logger: false
    });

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
        eventService: service
    });

    await app.ready();

    return {
        calls,

        get(query = '', authenticated = true) {
            return app.inject({
                method: 'GET',

                url: '/monitoring/events' + query,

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


// 5. Proteção da rota

test('Protege histórico de incidentes sem autenticação', async t => {
    const h = await createApp(t);

    const response = await h.get('', false);

    assert.equal(response.statusCode, 401);
    assert.deepEqual(h.calls, []);
});


// 6. Resumo e paginação

test('Retorna resumo de incidentes e paginação', async t => {
    const h = await createApp(t);

    const response = await h.get('?limit=1');

    assert.equal(response.statusCode, 200);

    const body = response.json();

    assert.equal(body.summary.total, 2);
    assert.equal(body.summary.open, 1);
    assert.equal(body.summary.resolved, 1);

    assert.equal(body.items.length, 1);
    assert.equal(body.pagination.has_more, true);

    assert.equal(
        body.items[0].duration_seconds,
        600
    );
});


// 7. Histórico vazio

test('Retorna HTTP 200 quando não existem incidentes', async t => {
    const h = await createApp(t, {
        empty: true
    });

    const response = await h.get();

    assert.equal(response.statusCode, 200);

    const body = response.json();

    assert.equal(body.summary.total, 0);
    assert.deepEqual(body.items, []);

    assert.equal(
        body.pagination.has_more,
        false
    );
});


// 8. Validação HTTP

test('Retorna HTTP 400 para filtros inválidos', async t => {
    const h = await createApp(t);

    for (const query of [
        '?severity=invalid',
        '?status=invalid',
        '?limit=101',
        '?interface_id=8',
        '?equipment_id=9223372036854775808'
    ]) {
        const response = await h.get(query);

        assert.equal(
            response.statusCode,
            400
        );
    }

    assert.deepEqual(h.calls, []);
});


// 9. Proteção dos detalhes internos

test('Não expõe detalhes internos de falhas no banco', async t => {
    const h = await createApp(t, {
        fail: true
    });

    const response = await h.get();

    assert.equal(response.statusCode, 500);

    assert.doesNotMatch(
        response.body,
        /Detalhe interno do banco/
    );
});
