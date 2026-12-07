
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');

const monitoringRoutes = require(
    '../../../src/modules/monitoring/routes/monitoringRoutes'
);

const {
    createMonitoringReadService,
    normalizeLink,
    normalizeWireGuardPeer
} = require(
    '../../../src/modules/monitoring/read/monitoringReadService'
);

const NOW = '2026-12-07T01:30:00.000Z';
const OLD = '2026-12-07T01:00:00.000Z';

const EQUIPMENT = {
    equipment_id: '42',
    status: 'online',
    configured: true,
    enabled: true,
    as_of: NOW,

    resource_interval_seconds: 30,
    interface_interval_seconds: 30,
    link_interval_seconds: 30,
    wireguard_interval_seconds: 60
};

function metric(
    metricType,
    value,
    unit,
    collectedAt = NOW
) {
    return {
        metric_type: metricType,
        value,
        unit,
        collected_at: collectedAt
    };
}

const LINK = {
    interface_id: '8',
    name: 'ether1',
    comment: 'WAN TESTE',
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

    last_seen_at: NOW,

    metrics: [
        metric('rx_rate', 2000000, 'bps'),
        metric('tx_rate', 1000000, 'bps'),
        metric('probe_latency_avg', 5, 'ms'),
        metric('probe_packet_loss', 0, 'percent'),
        metric('probe_packets_sent', 6, 'packets'),
        metric('probe_packets_received', 6, 'packets')
    ]
};

const PEER = {
    peer_id: '1',
    interface_id: '9',
    interface_name: 'wg-test',

    name: 'peer-test',
    comment: '',
    allowed_addresses: ['10.10.0.1/32'],

    interface_disabled: false,
    interface_present: true,
    interface_last_seen_at: NOW,

    reported_status: 'active',
    disabled: false,
    present: true,
    alerts_enabled: false,

    persistent_keepalive_seconds: 25,
    handshake_age_seconds: '12',

    rx_bytes: '18446744073709551615',
    tx_bytes: '2000',

    last_seen_at: NOW,

    metrics: [
        metric('wireguard_rx_rate', 1000, 'bps'),
        metric('wireguard_tx_rate', 2000, 'bps')
    ]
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
        async getEquipment(id) {
            calls.push(id);

            return id === '42'
                ? EQUIPMENT
                : null;
        },

        async listLinks(id, pagination, asOf) {
            assert.equal(id, '42');
            assert.equal(asOf, NOW);

            calls.push(pagination);

            return [
                LINK,
                {
                    ...LINK,
                    interface_id: '10',
                    name: 'ether2'
                }
            ];
        },

        async listWireGuardPeers(id, pagination, asOf) {
            assert.equal(id, '42');
            assert.equal(asOf, NOW);

            calls.push(pagination);

            return [PEER];
        }
    };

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
        service:
            createMonitoringReadService(repository)
    });

    await app.ready();

    return {
        calls,

        get(url, authenticated = true) {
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
    };
}


// 1. Segurança das rotas

test('Protege endpoints WAN e WireGuard sem autenticação', async t => {
    const h = await createApp(t);

    for (const route of ['links', 'wireguard']) {
        const response = await h.get(
            `/monitoring/equipments/42/${route}`,
            false
        );

        assert.equal(response.statusCode, 401);
    }

    assert.deepEqual(h.calls, []);
});


// 2. Links e paginação

test('Retorna links WAN paginados sem afirmar disponibilidade ISP', async t => {
    const h = await createApp(t);

    const response = await h.get(
        '/monitoring/equipments/42/links?limit=1'
    );

    assert.equal(response.statusCode, 200);

    const body = response.json();
    const link = body.items[0];

    assert.equal(body.items.length, 1);
    assert.equal(body.pagination.has_more, true);

    assert.equal(
        link.operational_status,
        'up'
    );

    assert.equal(
        link.traffic.download.value,
        2000000
    );

    assert.equal(
        link.traffic.upload.value,
        1000000
    );

    assert.equal(link.probe.latency_avg_ms, 5);

    assert.equal(
        link.probe.diagnostic_status,
        'online'
    );

    assert.equal(link.path_verified, false);
    assert.equal(link.internet_status, 'unknown');
});


// 3. WireGuard e precisão dos contadores

test('Retorna peers WireGuard com métricas e contadores precisos', async t => {
    const h = await createApp(t);

    const response = await h.get(
        '/monitoring/equipments/42/wireguard'
    );

    assert.equal(response.statusCode, 200);

    const peer = response.json().items[0];

    assert.equal(peer.status, 'active');
    assert.equal(peer.fresh, true);

    assert.equal(
        peer.rx_bytes,
        '18446744073709551615'
    );

    assert.equal(
        peer.traffic.download.value,
        1000
    );

    assert.equal(
        peer.handshake_age_seconds,
        '12'
    );

    assert.equal(
        Object.hasOwn(peer, 'private_key'),
        false
    );

    assert.equal(
        Object.hasOwn(peer, 'preshared_key'),
        false
    );
});


// 4. Equipamentos inexistentes

test('Retorna 404 em consultas de rede para equipamento inexistente', async t => {
    const h = await createApp(t);

    for (const route of ['links', 'wireguard']) {
        const response = await h.get(
            `/monitoring/equipments/99/${route}`
        );

        assert.equal(response.statusCode, 404);
    }
});


// 5. Parâmetros inválidos

test('Rejeita parâmetros inválidos nos endpoints de rede', async t => {
    const h = await createApp(t);

    for (const route of ['links', 'wireguard']) {
        for (const url of [
            `/monitoring/equipments/abc/${route}`,
            `/monitoring/equipments/42/${route}?limit=101`,
            `/monitoring/equipments/9223372036854775808/${route}`
        ]) {
            const response = await h.get(url);

            assert.equal(response.statusCode, 400);
        }
    }

    assert.deepEqual(h.calls, []);
});


// 6. Equipamento offline

test('Não apresenta tráfego e sondagem WAN como atuais quando offline', () => {
    const result = normalizeLink(
        LINK,
        {
            ...EQUIPMENT,
            status: 'offline'
        }
    );

    assert.equal(
        result.operational_status,
        'unknown'
    );

    assert.equal(
        result.traffic.download.value,
        null
    );

    assert.equal(result.probe.fresh, false);
    assert.equal(result.probe.packet_loss_percent, null);
});


// 7. Perda total e latência de outra coleta

test('Não combina perda total atual com latência anterior', () => {
    const result = normalizeLink(
        {
            ...LINK,

            metrics: [
                metric(
                    'probe_latency_avg',
                    5,
                    'ms',
                    '2026-12-07T01:29:30.000Z'
                ),
                metric('probe_packet_loss', 100, 'percent'),
                metric('probe_packets_sent', 6, 'packets'),
                metric('probe_packets_received', 0, 'packets')
            ]
        },
        EQUIPMENT
    );

    assert.equal(result.probe.fresh, true);

    assert.equal(
        result.probe.diagnostic_status,
        'offline'
    );

    assert.equal(
        result.probe.packet_loss_percent,
        100
    );

    assert.equal(
        result.probe.latency_avg_ms,
        null
    );

    assert.equal(
        result.internet_status,
        'unknown'
    );
});


// 8. Observações de sondagem incompatíveis

test('Rejeita combinação de métricas de sondagens diferentes', () => {
    const result = normalizeLink(
        {
            ...LINK,

            metrics: [
                metric('probe_packet_loss', 0, 'percent'),
                metric('probe_packets_sent', 6, 'packets'),
                metric(
                    'probe_packets_received',
                    6,
                    'packets',
                    '2026-12-07T01:29:30.000Z'
                )
            ]
        },
        EQUIPMENT
    );

    assert.equal(result.probe.fresh, false);

    assert.equal(
        result.probe.diagnostic_status,
        'unknown'
    );
});


// 9. Inventário WireGuard antigo

test('Retorna peer desconhecido com inventário desatualizado', () => {
    const result = normalizeWireGuardPeer(
        {
            ...PEER,
            interface_last_seen_at: OLD
        },
        EQUIPMENT
    );

    assert.equal(result.status, 'unknown');
    assert.equal(result.fresh, false);
    assert.equal(result.rx_bytes, null);
    assert.equal(result.handshake_age_seconds, null);

    assert.equal(
        result.last_known.status,
        'active'
    );
});


// 10. Interface WireGuard desabilitada

test('Respeita estado administrativo da interface WireGuard', () => {
    const result = normalizeWireGuardPeer(
        {
            ...PEER,
            interface_disabled: true
        },
        EQUIPMENT
    );

    assert.equal(result.status, 'disabled');

    assert.equal(
        result.traffic.download.value,
        null
    );
});


// 11. Taxas de amostras anteriores

test('Não reutiliza taxa de tráfego de uma amostra anterior', () => {
    const earlier =
        '2026-12-07T01:29:50.000Z';

    const link = normalizeLink(
        {
            ...LINK,
            metrics: [
                metric(
                    'rx_rate',
                    2000000,
                    'bps',
                    earlier
                )
            ]
        },
        EQUIPMENT
    );

    const peer = normalizeWireGuardPeer(
        {
            ...PEER,
            metrics: [
                metric(
                    'wireguard_rx_rate',
                    1000,
                    'bps',
                    earlier
                )
            ]
        },
        EQUIPMENT
    );

    assert.equal(
        link.traffic.download.value,
        null
    );

    assert.equal(
        peer.traffic.download.value,
        null
    );
});


// 12. Peer removido

test('Não apresenta peer ausente como ativo', () => {
    const result = normalizeWireGuardPeer(
        {
            ...PEER,
            present: false
        },
        EQUIPMENT
    );

    assert.equal(result.status, 'unknown');
    assert.equal(result.fresh, false);

    assert.equal(
        result.last_known.present,
        false
    );
});