const { readEngineConfig } = require('../engine/engineConfig');

const PROBE_TARGETS = [
    '8.8.8.8',
    '1.1.1.1'
];

const PACKET_COUNT = 3;

function parseRouterOSTime(value) {
    if (typeof value !== 'string') {
        return null;
    }

    const normalized = value.trim();

    const units = {
        s: 1000,
        ms: 1,
        us: 0.001,
        ns: 0.000001
    };

    const pattern = /(\d+(?:\.\d+)?)(ms|us|ns|s)/g;

    let total = 0;
    let consumed = '';

    for (const match of normalized.matchAll(pattern)) {
        total += Number(match[1]) * units[match[2]];
        consumed += match[0];
    }

    if (
        consumed.length === 0 ||
        consumed !== normalized ||
        !Number.isFinite(total)
    ) {
        return null;
    }

    return Number(total.toFixed(6));
}

function parsePacketCounter(value) {
    if (typeof value === 'string') {
        if (!/^\d+$/.test(value)) {
            return NaN;
        }

        value = Number(value);
    }

    if (
        typeof value !== 'number' ||
        !Number.isSafeInteger(value) ||
        value < 0
    ) {
        return NaN;
    }

    return value;
}

function parsePingResponse(response) {
    if (!Array.isArray(response) || response.length === 0) {
        throw new Error('Resposta de ping inválida.');
    }

    const last = response[response.length - 1];

    const sent = parsePacketCounter(last.sent);
    const received = parsePacketCounter(last.received);

    if (
        last.sent === undefined ||
        last.received === undefined ||
        !Number.isInteger(sent) ||
        !Number.isInteger(received) ||
        sent !== PACKET_COUNT ||
        received < 0 ||
        received > sent
    ) {
        throw new Error('Contadores de ping inválidos.');
    }

    const packetLoss =
        ((sent - received) / sent) * 100;

    const latencyAvg = received > 0
        ? parseRouterOSTime(last['avg-rtt'])
        : null;

    if (received > 0 && latencyAvg === null) {
        throw new Error('Latência retornada inválida.');
    }

    return {
        sent,
        received,
        packetLoss: Number(packetLoss.toFixed(2)),

        latencyAvg,

        latencyMin: received > 0
            ? parseRouterOSTime(last['min-rtt'])
            : null,

        latencyMax: received > 0
            ? parseRouterOSTime(last['max-rtt'])
            : null
    };
}

async function probeTarget(
    client,
    address,
    interfaceName,
    sourceAddress
) {
    try {
        const response = await client.ping({
            address,
            interfaceName,
            sourceAddress
        });

        return {
            address,
            success: true,
            ...parsePingResponse(response)
        };
    } catch (error) {
        return {
            address,
            success: false,
            error: error.code ?? 'PROBE_ERROR'
        };
    }
}

async function probeLink(
    client,
    { interfaceName, sourceAddress },
    { parallel = readEngineConfig().pingParallel } = {}
) {
    // No máximo dois destinos simultâneos por equipamento; as WANs
    // continuam sequenciais. Cada falha é tratada pelo probeTarget.
    const run = address => probeTarget(client, address, interfaceName, sourceAddress);
    const probes = [];
    if (parallel) {
        probes.push(...await Promise.all(PROBE_TARGETS.map(run)));
    } else {
        for (const address of PROBE_TARGETS) probes.push(await run(address));
    }

    const validProbes = probes.filter(
        probe => probe.success
    );

    const sent = validProbes.reduce(
        (total, probe) => total + probe.sent,
        0
    );

    const received = validProbes.reduce(
        (total, probe) => total + probe.received,
        0
    );

    const packetLoss = sent > 0
        ? Number(
            (((sent - received) / sent) * 100)
                .toFixed(2)
        )
        : null;

    const latencySum = validProbes.reduce(
        (total, probe) =>
            total +
            (probe.latencyAvg ?? 0) * probe.received,
        0
    );

    const latencyAvg = received > 0
        ? Number(
            (latencySum / received).toFixed(3)
        )
        : null;

    let probeStatus = 'unknown';

    if (validProbes.length === PROBE_TARGETS.length) {
        if (received === 0) {
            probeStatus = 'offline';
        } else if (received < sent) {
            probeStatus = 'degraded';
        } else {
            probeStatus = 'online';
        }
    }

    return {
        interfaceName,
        sourceAddress,
        probeStatus,

        sent,
        received,
        packetLoss,
        latencyAvg,

        probes,
        collectedAt: new Date().toISOString()
    };
}

module.exports = {
    parseRouterOSTime,
    parsePingResponse,
    probeLink
};
