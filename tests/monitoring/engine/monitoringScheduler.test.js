
const { test } = require('node:test');
const assert = require('node:assert/strict');

const MonitoringScheduler = require(
    '../../../src/modules/monitoring/engine/monitoringScheduler'
);

const NOW = Date.parse('2026-12-06T12:00:00.000Z');

const EQUIPMENT = {
    equipment_id: '42',
    name: 'MIKROTIK-TESTE',
    resource_interval_seconds: 30,
    interface_interval_seconds: 30,
    link_interval_seconds: 30,
    wireguard_interval_seconds: 60
};

function createHarness(t, options = {}) {
    

    const realPool = require(
        '../../../src/config/database'
    );

    const realDatabaseCalls = [];

    for (const method of ['query', 'connect']) {
        t.mock.method(realPool, method, async () => {
            realDatabaseCalls.push(method);

            const error = new Error(
                'Acesso indevido ao banco real durante teste.'
            );

            error.code = 'UNEXPECTED_REAL_DATABASE_ACCESS';

            throw error;
        });
    }

    t.after(() => {
        assert.deepEqual(
            realDatabaseCalls,
            [],
            'O Scheduler tentou acessar o banco real.'
        );
    });
    
    t.mock.timers.enable({
        apis: ['Date'],
        now: NOW
    });

    const calls = {
        queries: [],
        wireguard: [],
        links: [],
        logs: [],
        errors: []
    };

    const settings = Object.hasOwn(options, 'settings')
        ? options.settings
        : {
            status: 'online',
            last_success_at: new Date(NOW - 10000)
        };

    async function unexpected() {
        throw new Error('UNEXPECTED_DEPENDENCY_CALL');
    }

    const scheduler = new MonitoringScheduler({
        pool: {
            async query(sql, params) {
                calls.queries.push({ sql, params });

                if (
                    sql.includes('FROM monitoring_settings')
                ) {
                    return {
                        rows: settings ? [settings] : []
                    };
                }

                if (
                    sql.includes('FROM monitoring_interfaces i')
                ) {
                    return { rows: [] };
                }

                throw new Error('UNEXPECTED_QUERY');
            }
        },

        listEnabledEquipments: unexpected,
        probeAvailability: unexpected,
        collectResources: unexpected,
        collectInterfaces: unexpected,
        processEquipmentObservation: unexpected,
        processLinkObservation: unexpected,

        async collectWireGuard(id) {
            calls.wireguard.push(id);

            if (options.wireguardError) {
                throw options.wireguardError;
            }

            return options.wireguardResult ?? {
                skipped: false,
                discovered: 1,
                active: 1,
                stale: 0,
                disabled: 0,
                unknown: 0,
                metricsStored: 5
            };
        },

        async collectLinks(id) {
            calls.links.push(id);

            return {
                discovered: 0,
                probesExecuted: 0,
                trafficMetricsStored: 0,
                probeMetricsStored: 0,
                links: []
            };
        }
    });

    scheduler.running = true;

    scheduler.log = message => {
        calls.logs.push(message);
    };

    scheduler.logError = message => {
        calls.errors.push(message);
    };

    const schedule = scheduler.getSchedule(
        EQUIPMENT.equipment_id
    );

    Object.assign(schedule, {
        availability: NOW,
        resources: NOW,
        interfaces: NOW,
        links: NOW,
        wireguard: NOW - 60000
    });

    return {
        scheduler,
        schedule,
        calls
    };
}


// 1. Agendamento independente e ID correto

test('Executa WireGuard independentemente dos outros coletores', async t => {
    const { scheduler, schedule, calls } =
        createHarness(t);

    await scheduler.monitorEquipment(EQUIPMENT);

    assert.deepEqual(calls.wireguard, ['42']);
    assert.deepEqual(calls.links, []);
    assert.equal(schedule.wireguard, NOW);

    assert.equal(calls.queries.length, 1);
    assert.deepEqual(calls.queries[0].params, ['42']);

    assert.equal(calls.errors.length, 0);

    assert.ok(
        calls.logs.some(
            message => message.includes('5 métricas')
        )
    );
});


// 2. Nenhuma coleta agendada

test('Não acessa dependências quando nenhuma coleta está agendada', async t => {
    const { scheduler, schedule, calls } =
        createHarness(t);

    schedule.wireguard = NOW;

    await scheduler.monitorEquipment(EQUIPMENT);

    assert.deepEqual(calls.queries, []);
    assert.deepEqual(calls.wireguard, []);
    assert.deepEqual(calls.links, []);
    assert.deepEqual(calls.errors, []);
});


// 3 a 7. Observações indisponíveis ou inválidas

const invalidObservations = [
    {
        name: 'equipamento offline',
        settings: {
            status: 'offline',
            last_success_at: new Date(NOW - 1000)
        }
    },
    {
        name: 'observação antiga',
        settings: {
            status: 'online',
            last_success_at: new Date(NOW - 90001)
        }
    },
    {
        name: 'timestamp futuro',
        settings: {
            status: 'online',
            last_success_at: new Date(NOW + 1000)
        }
    },
    {
        name: 'timestamp inválido',
        settings: {
            status: 'online',
            last_success_at: 'invalid'
        }
    },
    {
        name: 'monitoramento indisponível',
        settings: null
    }
];

for (const observation of invalidObservations) {
    test(
        `Ignora WireGuard com ${observation.name}`,
        async t => {
            const { scheduler, schedule, calls } =
                createHarness(t, {
                    settings: observation.settings
                });

            await scheduler.monitorEquipment(EQUIPMENT);

            assert.deepEqual(calls.wireguard, []);
            assert.equal(schedule.wireguard, NOW);
            assert.deepEqual(calls.errors, []);

            assert.ok(
                calls.logs.some(
                    message => message.includes(
                        'Coleta WireGuard ignorada'
                    )
                )
            );
        }
    );
}


// 8. Coletor informa que a operação foi ignorada

test('Registra corretamente coleta WireGuard ignorada', async t => {
    const { scheduler, schedule, calls } =
        createHarness(t, {
            wireguardResult: {
                skipped: true,
                reason: 'monitoring_disabled'
            }
        });

    await scheduler.monitorEquipment(EQUIPMENT);

    assert.deepEqual(calls.wireguard, ['42']);
    assert.equal(schedule.wireguard, NOW);

    assert.ok(
        calls.logs.some(
            message => message.includes(
                'monitoring_disabled'
            )
        )
    );

    assert.deepEqual(calls.errors, []);

    assert.ok(
        calls.logs.every(
            message => !message.includes('métricas')
        )
    );
});


// 9. Erro durante coleta

test('Atualiza agendamento mesmo quando WireGuard falha', async t => {
    const error = new Error('Erro simulado');
    error.code = 'TIMEOUT';

    const { scheduler, schedule, calls } =
        createHarness(t, {
            wireguardError: error
        });

    await scheduler.monitorEquipment(EQUIPMENT);

    assert.equal(schedule.wireguard, NOW);
    assert.equal(calls.errors.length, 1);

    assert.match(
        calls.errors[0],
        /TIMEOUT/
    );

    assert.equal(calls.queries.length, 1);
});


// 10. Regressão do cálculo de validade WAN

test('Não coleta links com status online desatualizado', async t => {
    const { scheduler, schedule, calls } =
        createHarness(t, {
            settings: {
                status: 'online',
                last_success_at: new Date(NOW - 90001)
            }
        });

    schedule.wireguard = NOW;
    schedule.links = NOW - 30000;

    await scheduler.monitorEquipment(EQUIPMENT);

    assert.deepEqual(calls.links, []);
    assert.equal(schedule.links, NOW);
    assert.deepEqual(calls.errors, []);

    assert.ok(
        calls.logs.some(
            message => message.includes(
                'Coleta de links ignorada'
            )
        )
    );
});


// 11. Limite exato de validade

test('Aceita observação WireGuard no limite de 90 segundos', async t => {
    const { scheduler, calls } =
        createHarness(t, {
            settings: {
                status: 'online',
                last_success_at: new Date(NOW - 90000)
            }
        });

    await scheduler.monitorEquipment(EQUIPMENT);

    assert.deepEqual(calls.wireguard, ['42']);
    assert.deepEqual(calls.errors, []);
});


// 12. Coleta WAN com observação recente

test('Executa coleta de links quando status está atualizado', async t => {
    const { scheduler, schedule, calls } =
        createHarness(t);

    schedule.wireguard = NOW;
    schedule.links = NOW - 30000;

    await scheduler.monitorEquipment(EQUIPMENT);

    assert.deepEqual(calls.links, ['42']);
    assert.deepEqual(calls.wireguard, []);
    assert.deepEqual(calls.errors, []);
    assert.equal(schedule.links, NOW);
});
