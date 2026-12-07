const { test } = require('node:test');
const assert = require('node:assert/strict');
const MonitoringScheduler = require('../../../src/modules/monitoring/engine/monitoringScheduler');
const { probeAvailability } = require('../../../src/modules/monitoring/engine/availabilityProbe');
const { RouterOSRestError } = require('../../../src/integrations/routeros/routerosRestClient');

const NOW = Date.parse('2026-12-07T22:00:00Z');
const equipment = {
    equipment_id: '1', name: 'TESTE', status: 'online',
    resource_interval_seconds: 60, interface_interval_seconds: 30,
    link_interval_seconds: 30, wireguard_interval_seconds: 60
};
const unexpected = async () => { throw new Error('Dependência inesperada'); };
const dependencies = {
    getCredentials: async () => ({ host: '10.10.0.2' })
};
const withIdentity = value => ({
    ...dependencies,
    createClient: () => ({ getIdentity: async () => value })
});

test('Sondagem usa identidade REST autenticada e aceita os dois formatos', async () => {
    for (const value of [{ name: 'router' }, [{ name: 'router' }]]) {
        assert.deepEqual(await probeAvailability('1', withIdentity(value)), { error: null });
    }
});

test('Sondagem rejeita identidade inválida como erro REST, não como offline', async () => {
    for (const value of [null, [], {}, { name: '' }, [{ name: 'a' }, { name: 'b' }]]) {
        const result = await probeAvailability('1', withIdentity(value));
        assert.equal(result.error.code, 'INVALID_IDENTITY_RESPONSE');
    }
});

test('Preserva a categoria do erro REST sem mascarar falhas locais', async () => {
    for (const code of ['TIMEOUT', 'AUTH_ERROR', 'CERT_HAS_EXPIRED', 'HTTP_ERROR']) {
        const error = new RouterOSRestError('teste', code);
        const result = await probeAvailability('1', {
            ...dependencies, createClient: () => ({ getIdentity: async () => { throw error; } })
        });
        assert.equal(result.error, error);
    }
    await assert.rejects(probeAvailability('1', {
        ...dependencies, createClient: () => { throw new Error('CA indisponível'); }
    }), /CA indisponível/);
    assert.equal(await probeAvailability('1', {
        getCredentials: async () => null, createClient: unexpected
    }), null);
});

function harness(t, overrides = {}) {
    t.mock.timers.enable({ apis: ['Date'], now: NOW });
    const observations = [];
    const calls = { probe: 0, resources: 0, interfaces: 0 };
    const scheduler = new MonitoringScheduler({
        pool: { query: async sql => {
            if (sql.includes('FROM monitoring_interfaces')) return { rows: [] };
            throw new Error('SQL inesperado');
        } },
        probeAvailability: async () => { calls.probe++; return { error: null }; },
        collectResources: async () => {
            calls.resources++;
            return { metricsStored: 4, resources: {} };
        },
        collectInterfaces: async () => { calls.interfaces++; return { discovered: 1, running: 1 }; },
        collectLinks: unexpected, collectWireGuard: unexpected,
        processEquipmentObservation: async data => {
            observations.push(data);
            return { skipped: false, opened: [], resolved: [] };
        },
        ...overrides
    });
    scheduler.running = true;
    scheduler.log = () => {};
    scheduler.logError = () => {};
    const schedule = scheduler.getSchedule('1');
    Object.assign(schedule, { availability: NOW - 10000, resources: NOW,
        interfaces: NOW, links: NOW, wireguard: NOW });
    return { scheduler, schedule, observations, calls };
}

test('Disponibilidade vence em 10s sem coletar hardware ou gravar histórico', async t => {
    const { scheduler, schedule, observations, calls } = harness(t);
    await scheduler.monitorEquipment(equipment);
    await scheduler.monitorEquipment(equipment);
    assert.deepEqual(calls, { probe: 1, resources: 0, interfaces: 0 });
    assert.equal(observations.length, 1);
    assert.equal(observations[0].status, 'online');
    assert.equal(schedule.availability, NOW);
});

test('Reaproveita coleta de recursos e interfaces sem duplicar observações', async t => {
    const { scheduler, schedule, observations, calls } = harness(t);
    schedule.resources = NOW - 60000;
    schedule.interfaces = NOW - 30000;
    await scheduler.monitorEquipment(equipment);
    assert.deepEqual(calls, { probe: 0, resources: 1, interfaces: 1 });
    assert.equal(observations.length, 1);
    assert.equal(observations[0].status, 'online');
});

test('Timeout, autenticação e TLS continuam classificados separadamente', async t => {
    let code = 'TIMEOUT';
    const { scheduler, schedule, observations } = harness(t, {
        probeAvailability: async () => ({ error: new RouterOSRestError('teste', code) })
    });
    for (const [errorCode, status] of [['TIMEOUT','offline'], ['AUTH_ERROR','auth_error'], ['CERT_HAS_EXPIRED','tls_error']]) {
        code = errorCode;
        schedule.availability = Date.now() - 10000;
        await scheduler.monitorEquipment(equipment);
        assert.equal(observations.at(-1).status, status);
        assert.equal(observations.at(-1).errorCode, errorCode);
        t.mock.timers.setTime(Date.now() + 1);
    }
    assert.equal(observations.length, 3);
});

test('Falha local na sondagem não produz observação de indisponibilidade', async t => {
    const { scheduler, observations, schedule } = harness(t, {
        probeAvailability: async () => { throw new Error('Banco indisponível'); }
    });
    await scheduler.monitorEquipment(equipment);
    assert.equal(observations.length, 0);
    assert.equal(schedule.availability, NOW);
});

test('Fila reutiliza vaga livre sem duplicar trabalho ou aguardar equipamento lento', async () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ ...equipment, equipment_id: String(i + 1) }));
    const scheduler = new MonitoringScheduler({ listEnabledEquipments: async () => items });
    scheduler.running = true;
    scheduler.log = () => {};
    scheduler.logError = () => {};
    const gates = new Map();
    const launched = [];
    scheduler.monitorEquipmentWithLock = async item => {
        const id = item.equipment_id;
        launched.push(id);
        const gate = Promise.withResolvers();
        gates.set(id, gate);
        await gate.promise;
        const now = Date.now();
        Object.assign(scheduler.getSchedule(id), { availability: now, resources: now, interfaces: now, links: now, wireguard: now });
    };
    try {
        await scheduler.tick();
        assert.deepEqual(launched, ['1','2','3']);
        assert.equal(scheduler.inFlight.size, 3);
        await scheduler.tick();
        assert.equal(launched.length, 3);
        const second = scheduler.inFlight.get('2');
        gates.get('2').resolve();
        await second;
        await scheduler.tick();
        assert.deepEqual(launched, ['1','2','3','4']);
        assert.equal(scheduler.inFlight.size, 3);
        assert.ok(scheduler.inFlight.has('1'));
    } finally {
        const stopped = scheduler.stop();
        for (const gate of gates.values()) gate.resolve();
        await stopped;
    }
    assert.equal(scheduler.inFlight.size, 0);
    assert.equal(scheduler.running, false);
});

test('Encerramento aguarda trabalho em andamento antes de liberar o engine', async () => {
    const scheduler = new MonitoringScheduler({ listEnabledEquipments: async () => [equipment] });
    scheduler.running = true;
    scheduler.log = () => {};
    const gate = Promise.withResolvers();
    scheduler.monitorEquipmentWithLock = () => gate.promise;
    await scheduler.tick();
    let finished = false;
    const stopped = scheduler.stop().then(() => { finished = true; });
    await Promise.resolve();
    assert.equal(finished, false);
    gate.resolve();
    await stopped;
    assert.equal(finished, true);
    assert.equal(scheduler.inFlight.size, 0);
});


test('Recuperação offline antecipa hardware no próximo despacho sem duplicar a sondagem', async t => {
    const { scheduler, schedule, observations, calls } = harness(t);
    const offline = { ...equipment, status: 'offline' };
    schedule.links = NOW - 30000;
    await scheduler.monitorEquipment(offline);
    assert.equal(observations[0].status, 'online');
    assert.equal(schedule.resources, 0);
    assert.equal(calls.resources, 0);
    assert.equal(schedule.links, NOW - 30000);
    assert.equal(scheduler.hasDueWork(equipment), true);
    // Nesta passagem testamos somente recursos: WAN permanece agendada
    // no cenário real, sem ter sido marcada como executada na recuperação.
    schedule.links = NOW;
    t.mock.timers.setTime(NOW + 2000);
    await scheduler.monitorEquipment(equipment);
    assert.deepEqual(calls, { probe: 1, resources: 1, interfaces: 0 });
    assert.equal(observations.length, 2);
    assert.equal(schedule.resources, NOW + 2000);
});

test('Recuperação já acompanhada de recursos não agenda coleta duplicada', async t => {
    const { scheduler, schedule, calls } = harness(t);
    schedule.resources = NOW - 60000;
    await scheduler.monitorEquipment({ ...equipment, status: 'offline' });
    assert.equal(schedule.resources, NOW);
    assert.equal(calls.resources, 1);
    assert.equal(calls.probe, 0);
});

test('Recuperação não persistida não antecipa recursos', async t => {
    const { scheduler, schedule } = harness(t, {
        processEquipmentObservation: async () => ({ skipped: true, opened: [], resolved: [] })
    });
    await scheduler.monitorEquipment({ ...equipment, status: 'offline' });
    assert.equal(schedule.resources, NOW);
});
