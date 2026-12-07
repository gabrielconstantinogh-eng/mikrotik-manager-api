const { test } = require('node:test');
const assert = require('node:assert/strict');
const { collectResources } = require('../../../src/modules/monitoring/collectors/resourceCollector');

const OBSERVED_AT = '2026-12-07T12:00:00.000Z';

function setup(t, { failLatest = false, enabled = true, resources } = {}) {
    const client = {
        query: t.mock.fn(async (sql, params) => {
            if (sql.includes('FROM monitoring_settings')) return { rowCount: Number(enabled) };
            if (failLatest && sql.includes('INSERT INTO monitoring_resource_latest')) {
                throw new Error('latest write failed');
            }
            return { rowCount: params?.[1]?.length };
        }),
        release: t.mock.fn()
    };

    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(OBSERVED_AT) });
    const dependencies = {
        database: {
            async connect() {
                t.mock.timers.tick(1000);
                return client;
            }
        },
        getCredentials: async () => ({}),
        createClient: () => ({
            getResources: async () => resources ?? {
                'cpu-load': '0',
                'total-memory': '100',
                'free-memory': '100',
                'total-hdd-space': '',
                'free-hdd-space': '0',
                uptime: '0s'
            }
        })
    };
    return { collect: () => collectResources('1', dependencies), client };
}

test('Grava histórico e estado atual na mesma transação com timestamp da observação', async (t) => {
    const { collect, client } = setup(t);
    const result = await collect();
    const calls = client.query.mock.calls.map(call => call.arguments);

    assert.equal(calls[0][0], 'BEGIN');
    assert.match(calls[1][0], /enabled = TRUE\s+FOR UPDATE/);
    assert.match(calls[2][0], /INSERT INTO monitoring_metrics/);
    assert.deepEqual(calls[2][1], [
        '1', ['cpu_load', 'memory_usage', 'uptime'], [0, 0, 0],
        ['percent', 'percent', 'seconds'], OBSERVED_AT
    ]);
    assert.match(calls[3][0], /INSERT INTO monitoring_resource_latest/);
    assert.match(calls[3][0], /EXCLUDED.collected_at > monitoring_resource_latest.collected_at/);
    assert.deepEqual(calls[3][1], [
        '1', ['memory_total', 'memory_free', 'memory_used', 'disk_free'], [100, 100, 0, 0],
        ['bytes', 'bytes', 'bytes', 'bytes'], OBSERVED_AT
    ]);
    assert.equal(calls[4][0], 'COMMIT');
    assert.equal(result.metricsStored, 3);
    assert.equal(result.collectedAt, OBSERVED_AT);
    assert.equal(client.release.mock.callCount(), 1);
});

test('Reverte toda a coleta quando a gravação do estado atual falha', async (t) => {
    const { collect, client } = setup(t, { failLatest: true });

    await assert.rejects(collect(), /latest write failed/);
    const statements = client.query.mock.calls.map(call => call.arguments[0]);
    assert.match(statements[2], /INSERT INTO monitoring_metrics/);
    assert.equal(statements.at(-1), 'ROLLBACK');
    assert.ok(!statements.includes('COMMIT'));
    assert.equal(client.release.mock.callCount(), 1);
});

test('Não grava observações com monitoramento desabilitado', async (t) => {
    const { collect, client } = setup(t, { enabled: false });

    await assert.rejects(collect(), /Monitoramento desabilitado/);
    const statements = client.query.mock.calls.map(call => call.arguments[0]);
    assert.equal(statements.length, 3);
    assert.equal(statements.at(-1), 'ROLLBACK');
});

test('Aceita coleta com apenas uma métrica absoluta válida', async (t) => {
    const { collect, client } = setup(t, { resources: { 'free-memory': '0' } });

    assert.equal((await collect()).metricsStored, 0);
    const statements = client.query.mock.calls.map(call => call.arguments[0]);
    assert.ok(statements.some(sql => sql.includes('INSERT INTO monitoring_resource_latest')));
    assert.ok(!statements.some(sql => sql.includes('INSERT INTO monitoring_metrics')));
});
