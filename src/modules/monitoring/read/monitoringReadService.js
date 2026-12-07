
const {
    createMonitoringReadRepository
} = require('./monitoringReadRepository');

const {
    isFreshObservation
} = require('../utils/observationFreshness');

const STATUSES = Object.freeze([
    'online',
    'offline',
    'auth_error',
    'tls_error',
    'api_error',
    'unknown',
    'disabled',
    'not_configured'
]);

const MAX_BIGINT = 9223372036854775807n;

function isValidEquipmentId(id) {
    return (
        typeof id === 'string' &&
        /^[1-9]\d{0,18}$/.test(id) &&
        BigInt(id) <= MAX_BIGINT
    );
}

function normalizePagination({
    limit = 50,
    offset = 0
} = {}) {
    if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset > 10000
    ) {
        const error = new Error(
            'Parâmetros de paginação inválidos.'
        );

        error.code = 'INVALID_PAGINATION';

        throw error;
    }

    return { limit, offset };
}

function normalizeResourceMetric(
    metric,
    equipment
) {
    const nowMs =
        new Date(equipment.as_of).getTime();

    const maxAgeMs =
        Number(
            equipment.resource_interval_seconds
        ) * 3000;

    const fresh =
        equipment.status === 'online' &&
        Number.isFinite(metric.value) &&
        isFreshObservation(
            metric.collected_at,
            nowMs,
            maxAgeMs
        );

    return {
        metric_type: metric.metric_type,
        value: fresh ? metric.value : null,
        unit: metric.unit,
        collected_at: metric.collected_at,
        fresh
    };
}

function normalizeInterface(
    item,
    equipment
) {
    const nowMs =
        new Date(equipment.as_of).getTime();

    const maxAgeMs =
        Number(
            equipment.interface_interval_seconds
        ) * 2000;

    const fresh =
        equipment.status === 'online' &&
        isFreshObservation(
            item.last_seen_at,
            nowMs,
            maxAgeMs
        );

    let operationalStatus = 'unknown';

    if (fresh) {
        if (!item.present) {
            operationalStatus = 'missing';
        } else if (item.disabled) {
            operationalStatus = 'disabled';
        } else {
            operationalStatus =
                item.running ? 'up' : 'down';
        }
    }

    const countersAvailable =
        fresh && item.present;

    return {
        interface_id: item.interface_id,

        name: item.name,
        comment: item.comment,
        type: item.type,

        classification:
            item.classification,

        alerts_enabled:
            item.alerts_enabled,

        operational_status:
            operationalStatus,

        fresh,

        last_known: {
            running: item.running,
            disabled: item.disabled,
            present: item.present
        },

        rx_bytes: countersAvailable
            ? item.rx_bytes
            : null,

        tx_bytes: countersAvailable
            ? item.tx_bytes
            : null,

        rx_errors: countersAvailable
            ? item.rx_errors
            : null,

        tx_errors: countersAvailable
            ? item.tx_errors
            : null,

        first_seen_at: item.first_seen_at,
        last_seen_at: item.last_seen_at
    };
}

function sameObservation(first, second) {
    if (!first || !second) {
        return false;
    }

    const a = new Date(first).getTime();
    const b = new Date(second).getTime();

    return Number.isFinite(a) &&
        Number.isFinite(b) &&
        a === b;
}

function normalizeNetworkMetric(
    metrics,
    type,
    nowMs,
    maxAgeMs,
    available,
    expectedTimestamp = null
) {
    const metric = metrics.find(
        item => item.metric_type === type
    );

    if (!metric) {
        return {
            value: null,
            unit: null,
            collected_at: null,
            fresh: false
        };
    }

    const fresh =
        available &&
        Number.isFinite(metric.value) &&
        metric.value >= 0 &&
        isFreshObservation(
            metric.collected_at,
            nowMs,
            maxAgeMs
        ) &&
        (
            expectedTimestamp === null ||
            sameObservation(
                metric.collected_at,
                expectedTimestamp
            )
        );

    return {
        value: fresh ? metric.value : null,
        unit: metric.unit,
        collected_at: metric.collected_at,
        fresh
    };
}


function normalizeLink(item, equipment) {
    const networkInterface =
        normalizeInterface(item, equipment);

    const metrics = item.metrics ?? [];

    const nowMs =
        new Date(equipment.as_of).getTime();

    const maxTrafficAgeMs =
        Number(
            equipment.interface_interval_seconds
        ) * 2000;

    const maxProbeAgeMs =
        Number(
            equipment.link_interval_seconds
        ) * 2000;

    const available =
        networkInterface.fresh &&
        networkInterface.operational_status === 'up';

    const download = normalizeNetworkMetric(
        metrics,
        'rx_rate',
        nowMs,
        maxTrafficAgeMs,
        available,
        item.last_seen_at
    );

    const upload = normalizeNetworkMetric(
        metrics,
        'tx_rate',
        nowMs,
        maxTrafficAgeMs,
        available,
        item.last_seen_at
    );

    const loss = normalizeNetworkMetric(
        metrics,
        'probe_packet_loss',
        nowMs,
        maxProbeAgeMs,
        available
    );

    const probeAvailable =
        loss.fresh &&
        loss.value <= 100;

    const latency = normalizeNetworkMetric(
        metrics,
        'probe_latency_avg',
        nowMs,
        maxProbeAgeMs,
        probeAvailable && loss.value < 100,
        loss.collected_at
    );

    const sent = normalizeNetworkMetric(
        metrics,
        'probe_packets_sent',
        nowMs,
        maxProbeAgeMs,
        probeAvailable,
        loss.collected_at
    );

    const received = normalizeNetworkMetric(
        metrics,
        'probe_packets_received',
        nowMs,
        maxProbeAgeMs,
        probeAvailable,
        loss.collected_at
    );

    const probeValid =
        probeAvailable &&
        sent.fresh &&
        received.fresh &&
        Number.isInteger(sent.value) &&
        Number.isInteger(received.value) &&
        sent.value === 6 &&
        received.value <= sent.value &&
        Math.abs(
            loss.value -
            (
                (sent.value - received.value) /
                sent.value * 100
            )
        ) <= 0.01 &&
        (
            received.value === 0 ||
            latency.fresh
        );

    let diagnosticStatus = 'unknown';

    if (probeValid) {
        diagnosticStatus = received.value === 0
            ? 'offline'
            : received.value === sent.value
                ? 'online'
                : 'degraded';
    }

    return {
        ...networkInterface,

        // Ainda não homologado em ambiente multi-WAN.
        path_verified: false,
        internet_status: 'unknown',

        traffic: {
            download,
            upload
        },

        probe: {
            diagnostic_status: diagnosticStatus,
            collected_at: loss.collected_at,

            fresh: probeValid,

            latency_avg_ms: probeValid
                ? latency.value
                : null,

            packet_loss_percent: probeValid
                ? loss.value
                : null,

            packets_sent: probeValid
                ? sent.value
                : null,

            packets_received: probeValid
                ? received.value
                : null
        }
    };
}


function normalizeWireGuardPeer(item, equipment) {
    const nowMs =
        new Date(equipment.as_of).getTime();

    const maxPeerAgeMs =
        Number(
            equipment.wireguard_interval_seconds
        ) * 2000;

    const maxInterfaceAgeMs =
        Number(
            equipment.interface_interval_seconds
        ) * 2000;

    const fresh =
        equipment.status === 'online' &&
        item.present === true &&
        item.interface_present === true &&
        isFreshObservation(
            item.last_seen_at,
            nowMs,
            maxPeerAgeMs
        ) &&
        isFreshObservation(
            item.interface_last_seen_at,
            nowMs,
            maxInterfaceAgeMs
        );

    let status = 'unknown';

    if (fresh) {
        if (
            item.disabled ||
            item.interface_disabled
        ) {
            status = 'disabled';

        } else if (
            [
                'active',
                'stale',
                'never_connected'
            ].includes(item.reported_status)
        ) {
            status = item.reported_status;
        }
    }

    const ratesAvailable =
        fresh &&
        status !== 'disabled';

    const metrics = item.metrics ?? [];

    return {
        peer_id: item.peer_id,
        interface_id: item.interface_id,
        interface_name: item.interface_name,

        name: item.name,
        comment: item.comment,

        allowed_addresses:
            item.allowed_addresses,

        endpoint_address:
            item.endpoint_address,

        endpoint_port:
            item.endpoint_port,

        current_endpoint_address: fresh
            ? item.current_endpoint_address
            : null,

        current_endpoint_port: fresh
            ? item.current_endpoint_port
            : null,

        persistent_keepalive_seconds:
            item.persistent_keepalive_seconds,

        status,
        fresh,

        disabled: item.disabled,
        alerts_enabled: item.alerts_enabled,

        last_known: {
            status: item.reported_status,
            present: item.present,
            interface_present:
                item.interface_present,

            last_handshake_at:
                item.last_handshake_at
        },

        last_handshake_at: fresh
            ? item.last_handshake_at
            : null,

        handshake_age_seconds: fresh &&
            status !== 'disabled' &&
            item.handshake_age_seconds != null
                ? item.handshake_age_seconds
                : null,

        rx_bytes: fresh
            ? item.rx_bytes
            : null,

        tx_bytes: fresh
            ? item.tx_bytes
            : null,

        traffic: {
            download: normalizeNetworkMetric(
                metrics,
                'wireguard_rx_rate',
                nowMs,
                maxPeerAgeMs,
                ratesAvailable,
                item.last_seen_at
            ),

            upload: normalizeNetworkMetric(
                metrics,
                'wireguard_tx_rate',
                nowMs,
                maxPeerAgeMs,
                ratesAvailable,
                item.last_seen_at
            )
        },

        first_seen_at: item.first_seen_at,
        last_seen_at: item.last_seen_at
    };
}


function createMonitoringReadService(
    repository = createMonitoringReadRepository()
) {
    async function getOverview(options = {}) {
        const pagination =
            normalizePagination(options);

        const result =
            await repository.getOverview(
                pagination
            );

        const counts = Object.fromEntries(
            STATUSES.map(status => [
                status,
                result.counts[status] ?? 0
            ])
        );

        return {
            as_of: result.as_of,

            summary: {
                total: result.total,
                ...counts
            },

            pagination: {
                ...pagination,
                total: result.total,

                has_more:
                    pagination.offset +
                    result.items.length <
                    result.total
            },

            items: result.items
        };
    }

    async function getEquipment(id) {
        if (!isValidEquipmentId(id)) {
            const error = new Error(
                'ID do equipamento inválido.'
            );

            error.code = 'INVALID_EQUIPMENT_ID';

            throw error;
        }

        const equipment =
            await repository.getEquipment(id);

        if (!equipment) {
            return null;
        }

        const metrics = equipment.configured
            ? await repository.getLatestResourceMetrics(
                id,
                equipment.as_of
            )
            : [];

        return {
            ...equipment,

            resources: metrics.map(
                metric => normalizeResourceMetric(
                    metric,
                    equipment
                )
            )
        };
    }

    async function getInterfaces(
        id,
        options = {}
    ) {
        if (!isValidEquipmentId(id)) {
            const error = new Error(
                'ID do equipamento inválido.'
            );

            error.code = 'INVALID_EQUIPMENT_ID';

            throw error;
        }

        const pagination =
            normalizePagination(options);

        const equipment =
            await repository.getEquipment(id);

        if (!equipment) {
            return null;
        }

        const rows =
            await repository.listInterfaces(
                id,
                pagination
            );

        const items = rows
            .slice(0, pagination.limit)
            .map(item =>
                normalizeInterface(
                    item,
                    equipment
                )
            );

        return {
            equipment_id: id,
            equipment_status: equipment.status,
            as_of: equipment.as_of,

            pagination: {
                ...pagination,

                has_more:
                    rows.length > pagination.limit
            },

            items
        };
    }

    async function getNetworkPage(
        id,
        options,
        read,
        normalize
    ) {
        if (!isValidEquipmentId(id)) {
            const error = new Error(
                'ID do equipamento inválido.'
            );

            error.code = 'INVALID_EQUIPMENT_ID';

            throw error;
        }

        const pagination =
            normalizePagination(options);

        const equipment =
            await repository.getEquipment(id);

        if (!equipment) {
            return null;
        }

        const rows = await read(
            id,
            pagination,
            equipment.as_of
        );

        return {
            equipment_id: id,

            equipment_status: equipment.status,

            as_of: equipment.as_of,

            pagination: {
                ...pagination,

                has_more:
                    rows.length > pagination.limit
            },

            items: rows
                .slice(0, pagination.limit)
                .map(item =>
                    normalize(item, equipment)
                )
        };
    }

    async function getLinks(id, options = {}) {
        return getNetworkPage(
            id,
            options,
            repository.listLinks,
            normalizeLink
        );
    }

    async function getWireGuard(id, options = {}) {
        return getNetworkPage(
            id,
            options,
            repository.listWireGuardPeers,
            normalizeWireGuardPeer
        );
    }

    return {
        getOverview,
        getEquipment,
        getInterfaces,
        getLinks,
        getWireGuard
    };
}

module.exports = {
    createMonitoringReadService,
    normalizeResourceMetric,
    normalizeInterface,
    normalizeLink,
    normalizeWireGuardPeer,
    normalizePagination,
    isValidEquipmentId
};