const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const childProcess = require('node:child_process');
const timers = require('node:timers/promises');
const os = require('node:os');
const { promisify } = require('node:util');

const modulePath = require.resolve('../../src/modules/vps/vpsStatus');

function loadCollector(t, { readFile, statfs, systemctl }) {
    t.mock.method(fs, 'readFile', readFile);
    t.mock.method(fs, 'statfs', statfs);
    t.mock.method(timers, 'setTimeout', async () => {});
    // Mock the custom promisified implementation used by the collector.
    const originalExecFile = childProcess.execFile;
    const execFile = () => assert.fail('Unexpected call to execFile');
    execFile[promisify.custom] = systemctl;
    childProcess.execFile = execFile;
    t.after(() => { childProcess.execFile = originalExecFile; });
    t.mock.method(os, 'cpus', () => [{ times: { user: 20, idle: 80 } }]);
    t.mock.method(os, 'loadavg', () => [0, 0, 0]);
    t.mock.method(os, 'totalmem', () => 2 * 1024 * 1024);
    t.mock.method(os, 'uptime', () => 120);

    t.after(() => { delete require.cache[modulePath]; });
    return require(modulePath).collectVpsStatus;
}

test('collectVpsStatus keeps available information when metric sources fail', async (t) => {
    const unavailable = async () => { throw new Error('Unavailable'); };
    const collectVpsStatus = loadCollector(t, {
        readFile: unavailable,
        statfs: unavailable,
        systemctl: async (command, args) => {
            assert.equal(command, '/usr/bin/systemctl');
            const unit = args.at(-1);
            if (unit === 'mikrotik-monitor.service') return unavailable();
            if (unit === 'wg-quick@wg0.service') return { stdout: 'LoadState=not-found\n' };
            return { stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\n' };
        }
    });

    const result = await collectVpsStatus({ query: unavailable }, 'wg0');

    assert.equal(result.memory, null);
    assert.equal(result.disk, null);
    assert.equal(result.network, null);
    assert.equal(result.database, null);
    assert.ok(result.cpu.logicalCores > 0);
    assert.deepEqual(result.services.api, { state: 'active', subState: 'running' });
    assert.deepEqual(result.services.monitoring, { state: 'unknown' });
    assert.deepEqual(result.services.wireguard, { state: 'not-found' });
});

test('collectVpsStatus preserves unsigned 64-bit network counters through JSON', async (t) => {
    const receivedBytes = '18446744073709551615';
    const transmittedBytes = '9007199254740993';
    const netDev = [
        'Inter-| Receive | Transmit',
        ' face | bytes packets errs drop fifo frame compressed multicast | bytes packets errs drop fifo colls carrier compressed',
        '    lo: 10 0 0 0 0 0 0 0 20 0 0 0 0 0 0 0',
        `  eth0: ${receivedBytes} 0 0 0 0 0 0 0 ${transmittedBytes} 0 0 0 0 0 0 0`
    ].join('\n');
    const collectVpsStatus = loadCollector(t, {
        readFile: async (path) => path === '/proc/net/dev' ? netDev : 'MemAvailable: 1024 kB\n',
        statfs: async () => ({ blocks: 100, bsize: 4096, bfree: 40, bavail: 30 }),
        systemctl: async () => ({ stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\n' })
    });

    const result = await collectVpsStatus({
        query: async () => ({ rows: [{ sizeBytes: '12345' }] })
    });

    assert.deepEqual(JSON.parse(JSON.stringify(result)).network, [
        { name: 'eth0', receivedBytes, transmittedBytes }
    ]);
});
