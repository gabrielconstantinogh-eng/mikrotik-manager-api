const pool = require('../../../config/database');

const {
    RouterOSRestClient
} = require('../../../integrations/routeros/routerosRestClient');

const {
    getMonitoringCredentials
} = require('../configuration/monitoringRepository');

const {
    discoverLinks
} = require('../network/linkDiscoveryService');

const {
    probeLink
} = require('../network/linkProbeService');


const {
    isFreshObservation
} = require('../utils/observationFreshness');

const previousSamples = new Map();

function parseCounter(value) {
    if (value === null || value === undefined) {
        return null;
    }

    const normalized = String(value);

    if (!/^\d+$/.test(normalized)) {
        return null;
    }

    return BigInt(normalized);
}

function calculateRate(current, previous, elapsedSeconds) {
    if (
        current === null ||
        previous === null ||
        elapsedSeconds <= 0 ||
        current < previous
    ) {
        return null;
    }

    const difference = current - previous;

    const rate =
        Number(difference) * 8 / elapsedSeconds;

    if (!Number.isFinite(rate)) {
        return null;
    }

    return Number(rate.toFixed(2));
}

function getOperationalStatus(link) {
    if (!link.present) {
        return 'missing';
    }

    if (link.disabled) {
        return 'disabled';
    }

    if (!link.running) {
        return 'down';
    }

    return 'up';
}

async function collectLinkTraffic(equipmentId) {
    const id = String(equipmentId);

    const result = await pool.query(
        `SELECT
            i.id,
            i.name,
            i.comment,
            i.classification,
            i.running,
            i.disabled,
            i.present,
            i.rx_bytes,
            i.tx_bytes,
            i.last_seen_at,
            s.resource_interval_seconds,
            s.interface_interval_seconds,
            s.status AS equipment_status,
            s.last_success_at

         FROM monitoring_interfaces i

         JOIN monitoring_settings s
           ON s.equipment_id = i.equipment_id

         WHERE i.equipment_id = $1
           AND s.enabled = TRUE
           AND i.classification IN (
               'wan_primary',
               'wan_secondary'
           )

         ORDER BY i.id`,
        [id]
    );

    const links = [];
    const metrics = [];
    const pendingSamples = new Map();
    const activeKeys = new Set();

    for (const link of result.rows) {
        const key = `${id}:${link.id}`;

        activeKeys.add(key);

        const collectedAt =
            new Date(link.last_seen_at);

        const timestamp = collectedAt.getTime();

        const rxBytes = parseCounter(link.rx_bytes);
        const txBytes = parseCounter(link.tx_bytes);

        const previous = previousSamples.get(key);

        const maxAge =
            link.interface_interval_seconds * 2000;

        const maxSampleGap =
            link.interface_interval_seconds * 3000;

        const nowMs = Date.now();

        const maxStatusAgeMs = Math.max(
            30000,
            Math.min(
                Number(link.resource_interval_seconds),
                Number(link.interface_interval_seconds)
            ) * 3000
        );

        const fresh =
            link.equipment_status === 'online' &&
            isFreshObservation(
                link.last_success_at,
                nowMs,
                maxStatusAgeMs
            ) &&
            isFreshObservation(
                link.last_seen_at,
                nowMs,
                maxAge
            );

        const operationalStatus = fresh
            ? getOperationalStatus(link)
            : 'unknown';

        let downloadBps = null;
        let uploadBps = null;

        if (
            operationalStatus === 'up' &&
            previous &&
            timestamp > previous.timestamp
        ) {
            const elapsedSeconds =
                (timestamp - previous.timestamp) / 1000;

            if (elapsedSeconds * 1000 <= maxSampleGap) {
                downloadBps = calculateRate(
                    rxBytes,
                    previous.rxBytes,
                    elapsedSeconds
                );

                uploadBps = calculateRate(
                    txBytes,
                    previous.txBytes,
                    elapsedSeconds
                );
            }
        }

        if (operationalStatus === 'up') {
            if (
                !previous ||
                timestamp > previous.timestamp
            ) {
                pendingSamples.set(key, {
                    rxBytes,
                    txBytes,
                    timestamp
                });
            }
        } else {
            pendingSamples.set(key, null);
        }

        if (downloadBps !== null) {
            metrics.push({
                interfaceId: link.id,
                type: 'rx_rate',
                value: downloadBps,
                collectedAt
            });
        }

        if (uploadBps !== null) {
            metrics.push({
                interfaceId: link.id,
                type: 'tx_rate',
                value: uploadBps,
                collectedAt
            });
        }

        links.push({
            interfaceId: String(link.id),
            name: link.name,
            comment: link.comment,
            classification: link.classification,
            equipmentStatus: link.equipment_status,
            dataFresh: fresh,
            operationalStatus,

            // Ainda não executamos testes ativos.
            internetStatus: 'unknown',

            downloadBps,
            uploadBps,
            collectedAt
        });
    }

    if (metrics.length > 0) {
        const values = [];

        const placeholders = metrics.map(
            (metric, index) => {
                const offset = index * 6;

                values.push(
                    id,
                    metric.interfaceId,
                    metric.type,
                    metric.value,
                    'bps',
                    metric.collectedAt
                );

                return `(
                    $${offset + 1},
                    $${offset + 2},
                    $${offset + 3},
                    $${offset + 4},
                    $${offset + 5},
                    $${offset + 6}
                )`;
            }
        );

        await pool.query(
            `INSERT INTO monitoring_metrics (
                equipment_id,
                interface_id,
                metric_type,
                value,
                unit,
                collected_at
            )
            VALUES ${placeholders.join(', ')}`,
            values
        );
    }

    for (const [key, sample] of pendingSamples) {
        if (sample === null) {
            previousSamples.delete(key);
        } else {
            previousSamples.set(key, sample);
        }
    }

    for (const key of previousSamples.keys()) {
        if (
            key.startsWith(`${id}:`) &&
            !activeKeys.has(key)
        ) {
            previousSamples.delete(key);
        }
    }

    return {
        equipmentId: id,
        discovered: links.length,
        metricsStored: metrics.length,
        links
    };
}


async function storeProbeMetrics(
    equipmentId,
    interfaceId,
    probe
) {
    const metrics = [
        {
            type: 'probe_latency_avg',
            value: probe.latencyAvg,
            unit: 'ms'
        },
        {
            type: 'probe_packet_loss',
            value: probe.packetLoss,
            unit: 'percent'
        },
        {
            type: 'probe_packets_sent',
            value: probe.sent,
            unit: 'packets'
        },
        {
            type: 'probe_packets_received',
            value: probe.received,
            unit: 'packets'
        }
    ].filter(metric =>
        Number.isFinite(metric.value)
    );

    if (
        probe.probeStatus === 'unknown' ||
        metrics.length === 0
    ) {
        return 0;
    }

    const values = [];

    const placeholders = metrics.map(
        (metric, index) => {
            const offset = index * 6;

            values.push(
                equipmentId,
                interfaceId,
                metric.type,
                metric.value,
                metric.unit,
                probe.collectedAt
            );

            return `(
                $${offset + 1},
                $${offset + 2},
                $${offset + 3},
                $${offset + 4},
                $${offset + 5},
                $${offset + 6}
            )`;
        }
    );

    const result = await pool.query(`
        INSERT INTO monitoring_metrics (
            equipment_id,
            interface_id,
            metric_type,
            value,
            unit,
            collected_at
        )
        VALUES ${placeholders.join(', ')}
    `, values);

    return result.rowCount;
}


async function collectLinks(equipmentId, { policyDiagnostics = false } = {}) {
    const id = String(equipmentId);

    const traffic =
        await collectLinkTraffic(id);

    const discovery =
        await discoverLinks(id, { policyDiagnostics });

    const credentials =
        await getMonitoringCredentials(id);

    if (!credentials) {
        throw new Error(
            'Credenciais de monitoramento indisponíveis.'
        );
    }

    const client =
        new RouterOSRestClient(credentials);

    const trafficByInterface = new Map(
        traffic.links.map(link => [
            String(link.interfaceId),
            link
        ])
    );

    const links = [];

    let probeMetricsStored = 0;
    let probesExecuted = 0;

    for (const discovered of discovery.links) {
        const interfaceId =
            String(discovered.interfaceId);

        const trafficData =
            trafficByInterface.get(interfaceId);

        let probe = null;

        if (discovered.readyForProbe) {
            probe = await probeLink(client, {
                interfaceName:
                    discovered.interfaceName,

                sourceAddress:
                    discovered.sourceAddress
            });

            probesExecuted++;

            probeMetricsStored +=
                await storeProbeMetrics(
                    id,
                    interfaceId,
                    probe
                );
        }

        let operationalStatus = 'unknown';

        switch (discovered.discoveryStatus) {
            case 'missing':
                operationalStatus = 'missing';
                break;

            case 'disabled':
                operationalStatus = 'disabled';
                break;

            case 'interface_down':
                operationalStatus = 'down';
                break;

            case 'interface_unknown':
                operationalStatus = 'unknown';
                break;

            default:
                operationalStatus = 'up';
        }

        const internetStatus =
            discovered.pathVerified &&
            probe !== null
                ? probe.probeStatus
                : 'unknown';

        links.push({
            interfaceId,

            name: discovered.interfaceName,
            comment: discovered.comment,
            classification:
                discovered.classification,

            sourceAddress:
                discovered.sourceAddress,

            gateway: discovered.gateway,
            immediateGateway:
                discovered.immediateGateway,

            routingTable:
                discovered.routingTable,

            routeDistance:
                discovered.routeDistance,

            routeActive:
                discovered.routeActive,

            discoveryStatus:
                discovered.discoveryStatus,

            operationalStatus,
            internetStatus,

            pathVerified:
                discovered.pathVerified,

            downloadBps:
                operationalStatus === 'up'
                    ? trafficData?.downloadBps ?? null
                    : null,

            uploadBps:
                operationalStatus === 'up'
                    ? trafficData?.uploadBps ?? null
                    : null,

            probeStatus:
                probe?.probeStatus ?? 'unknown',

            latencyAvg:
                probe?.latencyAvg ?? null,

            packetLoss:
                probe?.packetLoss ?? null,

            probe,

            interfaceObservedAt:
                discovery.interfaceObservedAt,

            probeObservedAt:
                probe?.collectedAt ?? null,

            collectedAt:
                new Date().toISOString()
        });
    }

    return {
        equipmentId: id,

        discovered: links.length,
        probesExecuted,
        mainRouteEvidence: discovery.mainRouteEvidence ?? {status:'unknown',interfaceId:null,reason:'no_links'},
        probePolicy: discovery.probePolicy ?? {status:'unknown',reason:'no_links',pathVerified:false},
        trafficMetricsStored:
            traffic.metricsStored,

        probeMetricsStored,

        metricsStored:
            traffic.metricsStored +
            probeMetricsStored,

        links,

        collectedAt:
            new Date().toISOString()
    };
}

module.exports = {
    collectLinks
};
