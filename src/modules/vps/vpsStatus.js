const os = require('node:os');
const { readFile, statfs } = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');

const exec = promisify(execFile);
const units = {
    api: 'mikrotik-api.service',
    monitoring: 'mikrotik-monitor.service',
    retention: 'mikrotik-retention.timer',
    postgresql: 'postgresql.service',
    nginx: 'nginx.service'
};

function cpuTimes() {
    const processors = os.cpus();
    return processors.reduce((result, { times }) => {
        result.total += Object.values(times).reduce((sum, time) => sum + time, 0);
        result.idle += times.idle;
        return result;
    }, { logicalCores: processors.length, total: 0, idle: 0 });
}

async function cpuStatus() {
    const before = cpuTimes();
    await delay(250);
    const after = cpuTimes();
    const total = after.total - before.total;
    const idle = after.idle - before.idle;
    const usagePercent = before.logicalCores === after.logicalCores &&
        total > 0 && idle >= 0 && idle <= total
        ? Math.round(1000 * (total - idle) / total) / 10
        : null;
    return { logicalCores: after.logicalCores, usagePercent, loadAverage: os.loadavg() };
}

async function memoryStatus() {
    const data = await readFile('/proc/meminfo', 'utf8');
    const available = /^MemAvailable:\s+(\d+) kB$/m.exec(data);
    if (!available) return null;
    const totalBytes = os.totalmem();
    const availableBytes = Number(available[1]) * 1024;
    return { totalBytes, availableBytes, usedBytes: totalBytes - availableBytes };
}

async function diskStatus() {
    const disk = await statfs('/');
    return {
        totalBytes: disk.blocks * disk.bsize,
        usedBytes: (disk.blocks - disk.bfree) * disk.bsize,
        availableBytes: disk.bavail * disk.bsize
    };
}

async function networkStatus() {
    const data = await readFile('/proc/net/dev', 'utf8');
    return data.trimEnd().split('\n').slice(2).map((line) => {
        const [name, counters] = line.trim().split(':');
        const fields = counters.trim().split(/\s+/);
        // Decimal strings preserve Linux's 64-bit counters in JSON.
        return { name, receivedBytes: fields[0], transmittedBytes: fields[8] };
    }).filter(({ name }) => name !== 'lo');
}

async function unitStatus(unit) {
    const options = { timeout: 1500, maxBuffer: 8192 };
    const args = ['show', '--property=LoadState,ActiveState,SubState', '--', unit];
    let output;
    try {
        ({ stdout: output } = await exec('/usr/bin/systemctl', args, options));
    } catch (error) {
        if (error.stdout?.includes('LoadState=not-found')) return { state: 'not-found' };
        return { state: 'unknown' };
    }
    const values = new URLSearchParams(output.trim().split('\n').join('&'));
    if (values.get('LoadState') === 'not-found') return { state: 'not-found' };
    return {
        state: values.get('ActiveState') || 'unknown',
        subState: values.get('SubState') || null
    };
}

async function collectVpsStatus(pool, wireguardInterface) {
    const serviceUnits = { ...units };
    if (wireguardInterface && /^[a-zA-Z0-9_-]{1,15}$/.test(wireguardInterface)) {
        serviceUnits.wireguard = `wg-quick@${wireguardInterface}.service`;
    }
    const serviceChecks = Object.entries(serviceUnits).map(async ([name, unit]) => {
        return [name, await unitStatus(unit)];
    });
    const databaseSize = pool.query({
        text: 'SELECT pg_database_size(current_database()) AS "sizeBytes"',
        query_timeout: 2000
    }).then(({ rows }) => rows[0]);

    const [cpu, memory, disk, network, database, services] = await Promise.all([
        cpuStatus(),
        memoryStatus().catch(() => null),
        diskStatus().catch(() => null),
        networkStatus().catch(() => null),
        databaseSize.catch(() => null),
        Promise.all(serviceChecks).then(Object.fromEntries)
    ]);

    return {
        sampledAt: new Date().toISOString(),
        uptimeSeconds: Math.floor(os.uptime()),
        cpu,
        memory,
        disk,
        network,
        database,
        services: { wireguard: { state: 'unconfigured' }, ...services }
    };
}

module.exports = { collectVpsStatus };
