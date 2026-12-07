
const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
    isFreshObservation
} = require(
    '../../../src/modules/monitoring/utils/observationFreshness'
);

const MonitoringScheduler = require(
    '../../../src/modules/monitoring/engine/monitoringScheduler'
);

const {
    collectWireGuard
} = require(
    '../../../src/modules/monitoring/collectors/wireguardCollector'
);

const NOW = Date.parse('2026-12-06T12:00:00Z');


// Validação temporal compartilhada

test('Aceita observações recentes e no limite de validade', () => {
    assert.equal(
        isFreshObservation(
            new Date(NOW),
            NOW,
            60000
        ),
        true
    );

    assert.equal(
        isFreshObservation(
            new Date(NOW - 60000),
            NOW,
            60000
        ),
        true
    );
});


test('Rejeita observações antigas, futuras ou inválidas', () => {
    for (const timestamp of [
        null,
        undefined,
        '',
        false,
        0,
        'invalid',
        new Date(NOW - 60001),
        new Date(NOW + 1)
    ]) {
        assert.equal(
            isFreshObservation(
                timestamp,
                NOW,
                60000
            ),
            false
        );
    }

    assert.equal(
        isFreshObservation(
            new Date(NOW),
            NOW,
            NaN
        ),
        false
    );
});


// Integração com eventos WAN

function createSchedulerHarness() {
    const calls = [];

    const scheduler = new MonitoringScheduler({
        pool: {
            async query() {
                return {
                    rows: [{
                        id: '8',
                        name: 'ether1'
                    }]
                };
            }
        },

        async processLinkObservation(observation) {
            calls.push(observation);

            return {
                opened: [],
                resolved: []
            };
        }
    });

    scheduler.log = () => {};

    scheduler.logError = message => {
        assert.fail(message);
    };

    return { scheduler, calls };
}

const EQUIPMENT = {
    equipment_id: '42',
    name: 'MIKROTIK-TESTE',
    link_interval_seconds: 30
};

function createLink(interfaceObservedAt) {
    return {
        interfaceId: '8',
        operationalStatus: 'down',
        internetStatus: 'unknown',
        pathVerified: false,
        interfaceObservedAt,
        collectedAt: new Date(NOW).toISOString()
    };
}


test('Preserva timestamp original de observações WAN repetidas', async () => {
    const { scheduler, calls } =
        createSchedulerHarness();

    const original = new Date(
        NOW - 10000
    ).toISOString();

    const link = createLink(original);

    await scheduler.processLinkEvents(
        EQUIPMENT,
        [link],
        new Date(NOW).toISOString()
    );

    await scheduler.processLinkEvents(
        EQUIPMENT,
        [link],
        new Date(NOW + 5000).toISOString()
    );

    assert.equal(calls.length, 2);

    assert.equal(calls[0].observedAt, original);
    assert.equal(calls[1].observedAt, original);
});


test('Não confirma queda WAN com observação antiga', async () => {
    const { scheduler, calls } =
        createSchedulerHarness();

    const link = createLink(
        new Date(NOW - 60001).toISOString()
    );

    await scheduler.processLinkEvents(
        EQUIPMENT,
        [link],
        new Date(NOW).toISOString()
    );

    assert.equal(calls.length, 1);

    assert.equal(
        calls[0].link.operationalStatus,
        'unknown'
    );
});


test('Não confirma queda WAN com timestamp futuro', async () => {
    const { scheduler, calls } =
        createSchedulerHarness();

    const link = createLink(
        new Date(NOW + 1000).toISOString()
    );

    await scheduler.processLinkEvents(
        EQUIPMENT,
        [link],
        new Date(NOW).toISOString()
    );

    assert.equal(calls.length, 1);

    assert.equal(
        calls[0].link.operationalStatus,
        'unknown'
    );
});


// Integração com o WireGuard Collector

function createWireGuardHarness(t, interfaceAgeMs) {
    t.mock.timers.enable({
        apis: ['Date'],
        now: NOW
    });

    const realPool = require(
        '../../../src/config/database'
    );

    for (const method of ['query', 'connect']) {
        t.mock.method(realPool, method, async () => {
            assert.fail('Acesso indevido ao banco real.');
        });
    }

    const queries = [];
    let released = false;

    const dependencies = {
        async getCredentials() {
            return {};
        },

        createClient() {
            return {
                async getWireGuardPeers() {
                    return [{
                        '.id': '*1',
                        interface: 'wg-test',
                        'public-key': Buffer.alloc(
                            32, 1
                        ).toString('base64'),
                        disabled: 'false',
                        'last-handshake': '12s',
                        rx: '1000',
                        tx: '2000'
                    }];
                }
            };
        },

        database: {
            async connect() {
                return {
                    async query(sql) {
                        sql = sql.trim();
                        queries.push(sql);

                        if (
                            [
                                'BEGIN',
                                'COMMIT',
                                'ROLLBACK'
                            ].includes(sql)
                        ) {
                            return {};
                        }

                        if (
                            sql.includes(
                                'FROM monitoring_settings'
                            )
                        ) {
                            return {
                                rowCount: 1,
                                rows: [{
                                    equipment_id: '42',
                                    wireguard_interval_seconds: 60,
                                    interface_interval_seconds: 30
                                }]
                            };
                        }

                        if (
                            sql.includes(
                                'FROM monitoring_interfaces'
                            )
                        ) {
                            return {
                                rows: [{
                                    id: '8',
                                    name: 'wg-test',
                                    disabled: false,
                                    last_seen_at: new Date(
                                        NOW - interfaceAgeMs
                                    )
                                }]
                            };
                        }

                        if (
                            sql.startsWith('SELECT') &&
                            sql.includes(
                                'FROM monitoring_wireguard_peers'
                            )
                        ) {
                            return { rows: [] };
                        }

                        if (
                            sql.startsWith(
                                'INSERT INTO monitoring_wireguard_peers'
                            )
                        ) {
                            return {
                                rows: [{ id: '1' }]
                            };
                        }

                        if (
                            sql.startsWith(
                                'INSERT INTO monitoring_metrics'
                            )
                        ) {
                            return { rowCount: 3 };
                        }

                        if (
                            sql.startsWith(
                                'UPDATE monitoring_wireguard_peers'
                            )
                        ) {
                            return { rowCount: 0 };
                        }

                        assert.fail(
                            'Consulta inesperada.'
                        );
                    },

                    release() {
                        released = true;
                    }
                };
            }
        }
    };

    return {
        dependencies,
        queries,
        isReleased: () => released
    };
}


test('WireGuard ignora inventário de interfaces antigo', async t => {
    const harness =
        createWireGuardHarness(t, 60001);

    const result = await collectWireGuard(
        '42',
        harness.dependencies
    );

    assert.equal(result.skipped, true);

    assert.equal(
        result.reason,
        'interface_inventory_stale'
    );

    assert.ok(harness.queries.includes('ROLLBACK'));

    assert.ok(
        harness.queries.every(
            sql => !sql.startsWith('INSERT')
        )
    );

    assert.equal(harness.isReleased(), true);
});


test('WireGuard ignora inventário com timestamp futuro', async t => {
    const harness =
        createWireGuardHarness(t, -1000);

    const result = await collectWireGuard(
        '42',
        harness.dependencies
    );

    assert.equal(result.skipped, true);

    assert.equal(
        result.reason,
        'interface_inventory_stale'
    );

    assert.ok(harness.queries.includes('ROLLBACK'));
    assert.equal(harness.isReleased(), true);
});


test('WireGuard armazena métricas com inventário recente', async t => {
    const harness =
        createWireGuardHarness(t, 10000);

    const result = await collectWireGuard(
        '42',
        harness.dependencies
    );

    assert.equal(result.skipped, false);
    assert.equal(result.discovered, 1);
    assert.equal(result.active, 1);
    assert.equal(result.metricsStored, 3);

    assert.ok(harness.queries.includes('COMMIT'));
    assert.equal(harness.isReleased(), true);
});