
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const {
    acquireMonitoringLock,
    MONITORING_LOCK_ID
} = require(
    '../../../src/modules/monitoring/engine/monitoringLockService'
);

const {
    processEquipmentObservation
} = require(
    '../../../src/modules/monitoring/events/equipmentEventService'
);

const MonitoringScheduler = require(
    '../../../src/modules/monitoring/engine/monitoringScheduler'
);


// Testes do lock exclusivo

function createLockHarness(options = {}) {
    const client = new EventEmitter();
    const queries = [];
    const releases = [];

    let lostCount = 0;

    client.query = async (sql, params) => {
        queries.push({ sql, params });

        if (sql.includes('pg_try_advisory_lock')) {
            if (options.acquireError) {
                throw new Error('Falha simulada');
            }

            return {
                rows: [{
                    acquired: options.acquired ?? true
                }]
            };
        }

        if (sql.includes('pg_advisory_unlock')) {
            return {
                rows: [{
                    released: options.released ?? true
                }]
            };
        }

        assert.fail('Consulta inesperada.');
    };

    client.release = discard => {
        releases.push(discard);
    };

    const database = {
        async connect() {
            return client;
        }
    };

    return {
        client,
        queries,
        releases,
        acquire() {
            return acquireMonitoringLock(
                database,
                () => lostCount++
            );
        },
        lostCount: () => lostCount
    };
}


test('Mantém lock durante execução e libera sessão ao encerrar', async () => {
    const h = createLockHarness();

    const lock = await h.acquire();

    assert.ok(lock);
    assert.equal(MONITORING_LOCK_ID, 704006);
    assert.deepEqual(h.queries[0].params, [704006]);

    assert.equal(h.releases.length, 0);

    await lock.release();
    await lock.release();

    assert.equal(h.queries.length, 2);
    assert.deepEqual(h.releases, [true]);
});


test('Recusa segunda instância do Monitoring Engine', async () => {
    const h = createLockHarness({
        acquired: false
    });

    assert.equal(await h.acquire(), null);
    assert.deepEqual(h.releases, [true]);
    assert.equal(h.queries.length, 1);
});


test('Descarta conexão após falha na aquisição do lock', async () => {
    const h = createLockHarness({
        acquireError: true
    });

    await assert.rejects(
        h.acquire(),
        /Falha simulada/
    );

    assert.deepEqual(h.releases, [true]);
});


test('Notifica perda inesperada do lock uma única vez', async () => {
    const h = createLockHarness();

    const lock = await h.acquire();

    h.client.emit(
        'error',
        new Error('Conexão perdida')
    );

    h.client.emit('end');

    assert.equal(h.lostCount(), 1);

    await lock.release();

    assert.equal(h.queries.length, 1);
    assert.deepEqual(h.releases, [true]);
});


test('Descarta sessão quando liberação não é confirmada', async () => {
    const h = createLockHarness({
        released: false
    });

    const lock = await h.acquire();

    await assert.rejects(
        lock.release(),
        /liberação do lock/
    );

    assert.deepEqual(h.releases, [true]);
});


// Testes de consistência transacional

const OBSERVED_AT = '2026-12-06T12:00:00.000Z';

function createTransactionHarness(options = {}) {
    const calls = [];
    let released = false;

    const database = {
        async connect() {
            return {
                async query(sql, params) {
                    sql = sql.trim();

                    calls.push({ sql, params });

                    if (
                        sql.includes(
                            'FROM monitoring_settings'
                        )
                    ) {
                        return {
                            rowCount: 1,
                            rows: [{
                                equipment_id: '42'
                            }]
                        };
                    }

                    if (
                        sql.startsWith(
                            'UPDATE monitoring_settings'
                        )
                    ) {
                        return {
                            rowCount: options.stale ? 0 : 1
                        };
                    }

                    if (
                        sql.includes(
                            'FROM monitoring_event_state'
                        )
                    ) {
                        if (options.eventError) {
                            throw new Error(
                                'Falha simulada nos eventos'
                            );
                        }

                        return { rows: [] };
                    }

                    return { rows: [] };
                },

                release() {
                    released = true;
                }
            };
        }
    };

    return {
        database,
        calls,
        isReleased: () => released
    };
}


test('Persiste status e estados de incidentes na mesma transação', async () => {
    const h = createTransactionHarness();

    const result = await processEquipmentObservation({
        equipmentId: '42',
        status: 'online',
        observedAt: OBSERVED_AT
    }, h.database);

    assert.equal(result.skipped, false);
    assert.equal(h.calls[0].sql, 'BEGIN');

    const statusUpdate = h.calls.find(
        call => call.sql.startsWith(
            'UPDATE monitoring_settings'
        )
    );

    assert.deepEqual(statusUpdate.params, [
        '42',
        'online',
        null,
        OBSERVED_AT
    ]);

    const states = h.calls.filter(
        call => call.sql.startsWith(
            'INSERT INTO monitoring_event_state'
        )
    );

    assert.equal(states.length, 4);

    assert.ok(
        h.calls.indexOf(statusUpdate) <
        h.calls.indexOf(states[0])
    );

    assert.equal(
        h.calls.at(-1).sql,
        'COMMIT'
    );

    assert.equal(h.isReleased(), true);
});


test('Falha nos incidentes desfaz também a atualização do status', async () => {
    const h = createTransactionHarness({
        eventError: true
    });

    await assert.rejects(
        processEquipmentObservation({
            equipmentId: '42',
            status: 'offline',
            errorCode: 'TIMEOUT',
            observedAt: OBSERVED_AT
        }, h.database),
        /Falha simulada nos eventos/
    );

    assert.ok(
        h.calls.some(
            call => call.sql.startsWith(
                'UPDATE monitoring_settings'
            )
        )
    );

    assert.equal(
        h.calls.at(-1).sql,
        'ROLLBACK'
    );

    assert.equal(
        h.calls.some(
            call => call.sql === 'COMMIT'
        ),
        false
    );

    assert.equal(h.isReleased(), true);
});


test('Observação antiga não sobrescreve status atual', async () => {
    const h = createTransactionHarness({
        stale: true
    });

    const result = await processEquipmentObservation({
        equipmentId: '42',
        status: 'offline',
        observedAt: OBSERVED_AT
    }, h.database);

    assert.equal(result.skipped, true);
    assert.equal(result.reason, 'stale_observation');

    assert.ok(
        h.calls.every(
            call => !call.sql.includes(
                'monitoring_event_state'
            )
        )
    );

    assert.equal(h.calls.at(-1).sql, 'ROLLBACK');
    assert.equal(h.isReleased(), true);
});


test('Falha na persistência bloqueia coletas WAN e WireGuard', async t => {
    const now = Date.parse(OBSERVED_AT);

    t.mock.timers.enable({
        apis: ['Date'],
        now
    });

    const realPool = require(
        '../../../src/config/database'
    );

    for (const method of ['query', 'connect']) {
        t.mock.method(realPool, method, async () => {
            assert.fail('Acesso ao banco real.');
        });
    }

    const calls = {
        links: 0,
        wireguard: 0,
        errors: []
    };

    const scheduler = new MonitoringScheduler({
        pool: {
            async query(sql) {
                if (
                    sql.includes(
                        'FROM monitoring_settings'
                    )
                ) {
                    return {
                        rows: [{
                            status: 'online',
                            last_success_at: new Date(now)
                        }]
                    };
                }

                return { rows: [] };
            }
        },

        async collectResources() {
            return {
                metricsStored: 10,
                resources: {
                    cpuLoad: 5,
                    memoryUsage: 60
                }
            };
        },

        async processEquipmentObservation() {
            throw new Error('Falha transacional');
        },

        async collectLinks() {
            calls.links++;
        },

        async collectWireGuard() {
            calls.wireguard++;
        }
    });

    scheduler.running = true;
    scheduler.log = () => {};

    scheduler.logError = message => {
        calls.errors.push(message);
    };

    Object.assign(
        scheduler.getSchedule('42'),
        {
            resources: now - 30000,
            interfaces: now,
            links: now - 30000,
            wireguard: now - 60000
        }
    );

    await scheduler.monitorEquipment({
        equipment_id: '42',
        name: 'MIKROTIK-TESTE',
        resource_interval_seconds: 30,
        interface_interval_seconds: 30,
        link_interval_seconds: 30,
        wireguard_interval_seconds: 60
    });

    assert.equal(calls.links, 0);
    assert.equal(calls.wireguard, 0);
    assert.equal(calls.errors.length, 1);
});