const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFile, readdir } = require('node:fs/promises');
const { resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { collectResources } = require('../../../src/modules/monitoring/collectors/resourceCollector');
const { collectWireGuard } = require('../../../src/modules/monitoring/collectors/wireguardCollector');
const { createMonitoringReadRepository } = require('../../../src/modules/monitoring/read/monitoringReadRepository');
const { createMonitoringHistoryRepository } = require('../../../src/modules/monitoring/history/monitoringHistoryRepository');
const { createMonitoringHistoryService } = require('../../../src/modules/monitoring/history/monitoringHistoryService');
const { runMetricRetention } = require('../../../src/modules/monitoring/retention/metricRetentionService');

const testDatabase = process.env.MONITORING_TEST_DATABASE_URL;
const migrationsDir = resolve(__dirname, '../../../migrations');
const migration008 = '008_monitoring_storage_optimization.sql';
const observedAt = '2026-12-07T12:00:00.000Z';
const legacyAt = '2026-12-07T11:59:00.000Z';
const asOf = '2026-12-07T12:00:30.000Z';

test('Migration 008, coletores, consultas e retenção em PostgreSQL', {
    skip: !testDatabase && 'Configure MONITORING_TEST_DATABASE_URL para um PostgreSQL descartável',
    timeout: 15000
}, async (t) => {
    const client = new Client({ connectionString: testDatabase, connectionTimeoutMillis: 3000 });
    await client.connect();
    const schema = `test_storage_${randomUUID().replaceAll('-', '')}`;
    t.after(async () => {
        try {
            await client.query('ROLLBACK');
            await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        } finally {
            await client.end();
        }
    });
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    const database = {
        query: client.query.bind(client),
        connect: async () => ({ query: client.query.bind(client), release() {} })
    };

    const files = await readdir(migrationsDir);
    for (const file of files.filter(name => /^00[1-7]_/.test(name)).sort()) {
        await client.query(await readFile(resolve(migrationsDir, file), 'utf8'));
    }
    await client.query(`
        INSERT INTO equipments (name, host, username)
        VALUES ('router1', '10.10.0.2', 'monitor'), ('router2', '10.10.0.3', 'monitor');
        INSERT INTO monitoring_settings (equipment_id, enabled, password_ciphertext, password_nonce, password_auth_tag)
        VALUES (1, TRUE, decode('01', 'hex'), decode(repeat('00', 12), 'hex'), decode(repeat('00', 16), 'hex'));
        INSERT INTO monitoring_interfaces
            (equipment_id, routeros_id, name, type, classification, last_seen_at)
        VALUES (1, '*1', 'wan1', 'ether', 'wan_primary', '${legacyAt}'),
               (1, '*2', 'wg0', 'wg', 'wireguard', '${legacyAt}');
        INSERT INTO monitoring_wireguard_peers
            (equipment_id, interface_id, routeros_id, public_key, rx_bytes,
             tx_bytes, status, last_seen_at)
        VALUES (1, 2, '*3', '${Buffer.alloc(32, 1).toString('base64')}',
            18446744073709551555, 9007199254740993, 'active', '${legacyAt}');
        INSERT INTO monitoring_metrics
            (equipment_id, interface_id, peer_id, metric_type, value, unit, collected_at)
        VALUES
            (1, NULL, NULL, 'memory_total', 100, 'bytes', '${legacyAt}'),
            (1, NULL, NULL, 'memory_total', 120, 'bytes', '${legacyAt}'),
            (1, NULL, NULL, 'memory_total', 'NaN', 'bytes', '${observedAt}'),
            (1, NULL, NULL, 'disk_total', 99, 'bytes', '2099-01-01T00:00:00Z'),
            (1, 1, NULL, 'rx_rate', 11, 'bps', '${legacyAt}'),
            (1, 1, NULL, 'rx_rate', 12, 'bps', '${legacyAt}'),
            (1, 1, NULL, 'rx_rate', 99, 'bps', '2099-01-01T00:00:00Z'),
            (1, 2, 1, 'wireguard_rx_bytes', 100, 'bytes', '${legacyAt}'),
            (1, 2, 1, 'wireguard_rx_rate', 8, 'bps', '${legacyAt}');
    `);

    await client.query(await readFile(resolve(migrationsDir, migration008), 'utf8'));
    const countMetrics = async () =>
        (await client.query('SELECT COUNT(*)::INTEGER AS count FROM monitoring_metrics')).rows[0].count;
    assert.equal(await countMetrics(), 9);
    assert.equal((await client.query(
        'SELECT 1 FROM schema_migrations WHERE version = $1', [migration008]
    )).rowCount, 1);
    assert.deepEqual((await client.query(
        'SELECT metric_type, value FROM monitoring_resource_latest'
    )).rows, [{ metric_type: 'memory_total', value: 120 }]);
    await client.query('INSERT INTO monitoring_settings (equipment_id) VALUES (2)');
    assert.deepEqual((await client.query(`
        SELECT resource_interval_seconds, interface_interval_seconds, link_interval_seconds,
               wireguard_interval_seconds FROM monitoring_settings ORDER BY equipment_id
    `)).rows.map(Object.values), [[30, 30, 30, 60], [60, 30, 30, 60]]);

    const reads = createMonitoringReadRepository(database);
    const history = createMonitoringHistoryService(
        createMonitoringHistoryRepository(database), () => new Date(asOf)
    );
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(observedAt) });
    const resourceDependencies = {
        database,
        getCredentials: async () => ({}),
        createClient: () => ({
            getResources: async () => ({ 'cpu-load': '0', 'total-memory': '200', 'free-memory': '200' })
        })
    };

    // Rejeita a segunda escrita para verificar o rollback real também no histórico.
    await client.query('ALTER TABLE monitoring_resource_latest ADD CONSTRAINT test_latest_limit CHECK (value < 200)');
    await assert.rejects(collectResources('1', resourceDependencies), { code: '23514' });
    assert.equal(await countMetrics(), 9);
    await client.query('ALTER TABLE monitoring_resource_latest DROP CONSTRAINT test_latest_limit');
    assert.equal((await collectResources('1', resourceDependencies)).metricsStored, 2);
    assert.equal(await countMetrics(), 11);

    t.mock.timers.setTime(Date.parse(legacyAt));
    await collectResources('1', {
        ...resourceDependencies,
        createClient: () => ({ getResources: async () => ({ 'total-memory': '150' }) })
    });
    const current = await reads.getLatestResourceMetrics('1', asOf);
    assert.equal(current.find(metric => metric.metric_type === 'memory_total').value, 200);
    assert.equal(current.find(metric => metric.metric_type === 'memory_used').value, 0);
    assert.equal(current.find(metric => metric.metric_type === 'cpu_load').value, 0);
    assert.deepEqual(
        (await reads.getLatestResourceMetrics('1', legacyAt)).map(({ metric_type, value }) =>
            [metric_type, value]),
        [['memory_total', 120]]
    );

    t.mock.timers.setTime(Date.parse(observedAt));
    const wg = await collectWireGuard('1', {
        database,
        getCredentials: async () => ({}),
        createClient: () => ({
            getWireGuardPeers: async () => [{
                '.id': '*3',
                interface: 'wg0',
                'public-key': Buffer.alloc(32, 1).toString('base64'),
                'last-handshake': '0s',
                disabled: 'false',
                rx: '18446744073709551615',
                tx: '9007199254740993'
            }]
        })
    });
    assert.equal(wg.metricsStored, 3);
    assert.deepEqual((await client.query(`
        SELECT metric_type FROM monitoring_metrics WHERE peer_id = 1 AND collected_at = $1
        ORDER BY metric_type
    `, [observedAt])).rows.map(row => row.metric_type), [
        'wireguard_handshake_age', 'wireguard_rx_rate', 'wireguard_tx_rate'
    ]);

    const page = { limit: 10, offset: 0 };
    const links = await reads.listLinks('1', page, asOf);
    assert.equal(links.length, 1);
    assert.equal(links[0].metrics[0].value, 12);
    const peers = await reads.listWireGuardPeers('1', page, asOf);
    assert.equal(peers.length, 1);
    assert.equal(peers[0].rx_bytes, '18446744073709551615');
    assert.equal(peers[0].tx_bytes, '9007199254740993');
    assert.deepEqual(peers[0].metrics.map(({ metric_type, value }) => [metric_type, value]), [
        ['wireguard_rx_rate', 8], ['wireguard_tx_rate', 0]
    ]);

    const window = { from: '2026-12-07T11:58:00Z', to: asOf };
    const resourceHistory = await history.getHistory('1', { ...window, metric: 'memory_total' });
    assert.deepEqual(resourceHistory.points.map(point => point.value), [100, 120]);
    const peerHistory = await history.getHistory('1', {
        ...window, metric: 'wireguard_rx_bytes', interface_id: '2', peer_id: '1'
    });
    assert.deepEqual(peerHistory.points.map(point => point.value), [100]);

    await runMetricRetention({ now: new Date('2026-12-09T12:00:00Z') }, database);
    const rollupHistory = createMonitoringHistoryService(
        createMonitoringHistoryRepository(database), () => new Date('2026-12-09T12:00:00Z')
    );
    const rollup = await rollupHistory.getHistory('1', {
        metric: 'memory_total', resolution: '5m',
        from: '2026-12-07T11:55:00Z', to: '2026-12-07T12:00:00Z'
    });
    const [{ value, min, max, sum, sample_count: sampleCount }] = rollup.points;
    assert.deepEqual({ value, min, max, sum, sampleCount },
        { value: 110, min: 100, max: 120, sum: 220, sampleCount: 2 });

    await client.query('DELETE FROM monitoring_interfaces WHERE id = 2');
    assert.equal((await client.query('SELECT 1 FROM monitoring_metrics WHERE peer_id = 1')).rowCount, 0);
    assert.equal((await client.query('SELECT 1 FROM monitoring_metric_rollups WHERE peer_id = 1')).rowCount, 0);
    await client.query('DELETE FROM equipments WHERE id = 1');
    assert.equal((await client.query('SELECT 1 FROM monitoring_resource_latest')).rowCount, 0);
});
