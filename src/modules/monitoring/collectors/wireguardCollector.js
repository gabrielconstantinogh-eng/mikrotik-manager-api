
const pool = require('../../../config/database');

const {
    RouterOSRestClient
} = require('../../../integrations/routeros/routerosRestClient');

const {
    getMonitoringCredentials
} = require('../configuration/monitoringRepository');

const {
    isFreshObservation
} = require('../utils/observationFreshness');

const HANDSHAKE_ACTIVE_SECONDS = 180;

function parseBoolean(value) {
    if (value === true || value === 'true') {
        return true;
    }

    if (value === false || value === 'false') {
        return false;
    }

    return null;
}

function parseCounter(value) {
    if (
        typeof value !== 'string' ||
        !/^\d{1,20}$/.test(value)
    ) {
        return null;
    }

    return value;
}

function parsePort(value) {
    if (
        typeof value !== 'string' ||
        !/^\d+$/.test(value)
    ) {
        return null;
    }

    const port = Number(value);

    return Number.isInteger(port) &&
        port >= 1 &&
        port <= 65535
        ? port
        : null;
}

function parseDuration(value) {
    if (
        typeof value !== 'string' ||
        value.length === 0
    ) {
        return null;
    }

    if (value === '0') {
        return 0;
    }

    const units = {
        w: 604800,
        d: 86400,
        h: 3600,
        m: 60,
        s: 1
    };

    const matches = [
        ...value.matchAll(/(\d+)([wdhms])/g)
    ];

    if (
        matches.length === 0 ||
        matches.map(match => match[0]).join('') !== value
    ) {
        return null;
    }

    const seen = new Set();

    let seconds = 0;

    for (const match of matches) {
        const unit = match[2];

        if (seen.has(unit)) {
            return null;
        }

        seen.add(unit);

        seconds += Number(match[1]) * units[unit];
    }

    return Number.isSafeInteger(seconds) &&
        seconds >= 0
        ? seconds
        : null;
}

function parseAllowedAddresses(value) {
    if (typeof value !== 'string') {
        return [];
    }

    return [
        ...new Set(
            value
                .split(',')
                .map(address => address.trim())
                .filter(Boolean)
        )
    ];
}

function optionalString(value, maxLength = 255) {
    if (typeof value !== 'string') {
        return null;
    }

    const normalized = value.trim();

    if (
        normalized.length === 0 ||
        normalized.length > maxLength
    ) {
        return null;
    }

    return normalized;
}

function isValidPublicKey(value) {
    if (
        typeof value !== 'string' ||
        !/^[A-Za-z0-9+/]{43}=$/.test(value)
    ) {
        return false;
    }

    const decoded = Buffer.from(value, 'base64');

    return decoded.length === 32 &&
        decoded.toString('base64') === value &&
        decoded.some(byte => byte !== 0);
}

function classifyPeer({
    disabled,
    handshakeAgeSeconds,
    neverConnected = false
}) {
    if (disabled === true) {
        return 'disabled';
    }

    if (disabled !== false) {
        return 'unknown';
    }

    if (neverConnected) {
        return 'never_connected';
    }

    if (
        !Number.isSafeInteger(handshakeAgeSeconds) ||
        handshakeAgeSeconds < 0
    ) {
        return 'unknown';
    }

    return handshakeAgeSeconds <=
        HANDSHAKE_ACTIVE_SECONDS
        ? 'active'
        : 'stale';
}

function normalizePeer(raw, collectedAt = new Date()) {
    if (
        !raw ||
        typeof raw !== 'object' ||
        Array.isArray(raw)
    ) {
        throw new Error('Peer WireGuard inválido.');
    }

    const routerosId = optionalString(raw['.id'], 50);

    const interfaceName = optionalString(
        raw.interface
    );

    const publicKey = raw['public-key'];

    if (
        !routerosId ||
        !interfaceName ||
        !isValidPublicKey(publicKey)
    ) {
        throw new Error(
            'Identificação WireGuard inválida.'
        );
    }

    const disabled = parseBoolean(raw.disabled);

    if (disabled === null) {
        throw new Error(
            'Estado administrativo WireGuard inválido.'
        );
    }

    const observationTime =
        new Date(collectedAt).getTime();

    if (
        collectedAt === null ||
        !Number.isFinite(observationTime)
    ) {
        throw new Error(
            'Timestamp WireGuard inválido.'
        );
    }

    const handshakeAgeSeconds = parseDuration(
        raw['last-handshake']
    );

    const rxBytes = parseCounter(raw.rx);
    const txBytes = parseCounter(raw.tx);

    // Um handshake ausente não é suficiente
    // para afirmar que o peer nunca se conectou.
    const neverConnected = false;

    let lastHandshakeAt = null;

    if (handshakeAgeSeconds !== null) {
        const handshakeTime =
            observationTime -
            handshakeAgeSeconds * 1000;

        const date = new Date(handshakeTime);

        if (Number.isFinite(date.getTime())) {
            lastHandshakeAt = date.toISOString();
        }
    }

    const keepalive = parseDuration(
        raw['persistent-keepalive']
    );

    // Lista explícita de campos permitidos.
    // Nunca retornar o objeto original.

    return {
        routerosId,
        interfaceName,
        publicKey,

        name: optionalString(raw.name) ?? '',

        comment:
            typeof raw.comment === 'string'
                ? raw.comment
                : '',

        allowedAddresses: parseAllowedAddresses(
            raw['allowed-address']
        ),

        endpointAddress: optionalString(
            raw['endpoint-address']
        ),

        endpointPort: parsePort(
            raw['endpoint-port']
        ),

        currentEndpointAddress: optionalString(
            raw['current-endpoint-address']
        ),

        currentEndpointPort: parsePort(
            raw['current-endpoint-port']
        ),

        persistentKeepaliveSeconds:
            keepalive !== null &&
            keepalive <= 2147483647
                ? keepalive
                : null,

        handshakeAgeSeconds:
            lastHandshakeAt !== null
                ? handshakeAgeSeconds
                : null,

        lastHandshakeAt,

        rxBytes,
        txBytes,
        disabled,

        status: classifyPeer({
            disabled,
            handshakeAgeSeconds:
                lastHandshakeAt !== null
                    ? handshakeAgeSeconds
                    : null,
            neverConnected
        })
    };
}


function calculateRate(
    previousCounter,
    currentCounter,
    elapsedSeconds,
    maxGapSeconds = 180
) {
    const previous = parseCounter(previousCounter);
    const current = parseCounter(currentCounter);

    if (
        previous === null ||
        current === null ||
        !Number.isFinite(elapsedSeconds) ||
        elapsedSeconds <= 0 ||
        elapsedSeconds > maxGapSeconds
    ) {
        return null;
    }

    const difference =
        BigInt(current) - BigInt(previous);

    if (difference < 0n) {
        // Contador reiniciado.
        return null;
    }

    const rate =
        Number(difference) * 8 / elapsedSeconds;

    return Number.isFinite(rate)
        ? Math.round(rate * 100) / 100
        : null;
}


async function storePeerMetrics(
    client,
    {
        equipmentId,
        interfaceId,
        peerId,
        peer,
        previous,
        status,
        collectedAt,
        intervalSeconds
    }
) {
    const metrics = [];

    function addMetric(type, value, unit) {
        if (
            typeof value === 'number' &&
            Number.isFinite(value) &&
            value >= 0
        ) {
            metrics.push({
                type,
                value,
                unit
            });
        }
    }

    if (peer.rxBytes !== null) {
        addMetric(
            'wireguard_rx_bytes',
            Number(peer.rxBytes),
            'bytes'
        );
    }

    if (peer.txBytes !== null) {
        addMetric(
            'wireguard_tx_bytes',
            Number(peer.txBytes),
            'bytes'
        );
    }

    addMetric(
        'wireguard_handshake_age',
        peer.handshakeAgeSeconds,
        'seconds'
    );

    if (
        previous &&
        previous.present === true &&
        previous.status !== 'disabled' &&
        status !== 'disabled'
    ) {
        const elapsedSeconds = (
            new Date(collectedAt).getTime() -
            new Date(previous.last_seen_at).getTime()
        ) / 1000;

        const maxGapSeconds =
            intervalSeconds * 3;

        addMetric(
            'wireguard_rx_rate',
            calculateRate(
                previous.rx_bytes,
                peer.rxBytes,
                elapsedSeconds,
                maxGapSeconds
            ),
            'bps'
        );

        addMetric(
            'wireguard_tx_rate',
            calculateRate(
                previous.tx_bytes,
                peer.txBytes,
                elapsedSeconds,
                maxGapSeconds
            ),
            'bps'
        );
    }

    if (metrics.length === 0) {
        return 0;
    }

    const result = await client.query(`
        INSERT INTO monitoring_metrics (
            equipment_id,
            interface_id,
            peer_id,
            metric_type,
            value,
            unit,
            collected_at
        )
        SELECT
            $1::BIGINT,
            $2::BIGINT,
            $3::BIGINT,
            metric.type,
            metric.value,
            metric.unit,
            $4::TIMESTAMPTZ

        FROM UNNEST(
            $5::TEXT[],
            $6::DOUBLE PRECISION[],
            $7::TEXT[]
        ) AS metric(type, value, unit)
    `, [
        equipmentId,
        interfaceId,
        peerId,
        collectedAt,
        metrics.map(metric => metric.type),
        metrics.map(metric => metric.value),
        metrics.map(metric => metric.unit)
    ]);

    return result.rowCount;
}

async function collectWireGuard(
    equipmentId,
    {
        database = pool,
        getCredentials = getMonitoringCredentials,
        createClient = credentials =>
            new RouterOSRestClient(credentials)
    } = {}
) {
    const credentials =
        await getCredentials(equipmentId);

    if (!credentials) {
        throw new Error(
            'Credenciais de monitoramento indisponíveis.'
        );
    }

    const routeros = createClient(credentials);

    const rawPeers =
        await routeros.getWireGuardPeers();

    const collectedAt = new Date().toISOString();

    if (!Array.isArray(rawPeers)) {
        throw new Error(
            'Resposta WireGuard inválida.'
        );
    }

    const peers = rawPeers.map(
        raw => normalizePeer(raw, collectedAt)
    );

    const identities = new Set();

    for (const peer of peers) {
        const identity = JSON.stringify([
            peer.interfaceName,
            peer.publicKey
        ]);

        if (identities.has(identity)) {
            throw new Error(
                'Peer WireGuard duplicado na resposta.'
            );
        }

        identities.add(identity);
    }

    const client = await database.connect();

    try {
        await client.query('BEGIN');

        const settings = await client.query(`
            SELECT
                equipment_id,
                wireguard_interval_seconds,
                interface_interval_seconds
            FROM monitoring_settings
            WHERE equipment_id = $1
              AND enabled = TRUE
            FOR UPDATE
        `, [equipmentId]);

        if (settings.rowCount === 0) {
            await client.query('ROLLBACK');

            return {
                equipmentId,
                skipped: true,
                reason: 'monitoring_disabled'
            };
        }

        const interfaces = await client.query(`
            SELECT id, name, disabled, last_seen_at
            FROM monitoring_interfaces
            WHERE equipment_id = $1
              AND present = TRUE
              AND type = 'wg'
        `, [equipmentId]);

        const interfaceMap = new Map(
            interfaces.rows.map(
                row => [row.name, row]
            )
        );

        const maxInterfaceAgeMs =
            Number(
                settings.rows[0].interface_interval_seconds
            ) * 2000;

        const peerObservationMs =
            new Date(collectedAt).getTime();

        for (const peer of peers) {
            const networkInterface =
                interfaceMap.get(peer.interfaceName);

            const fresh =
                networkInterface &&
                isFreshObservation(
                    networkInterface.last_seen_at,
                    peerObservationMs,
                    maxInterfaceAgeMs
                );

            if (!fresh) {
                await client.query('ROLLBACK');

                return {
                    equipmentId,
                    skipped: true,
                    reason: networkInterface
                        ? 'interface_inventory_stale'
                        : 'interface_inventory_missing'
                };
            }
        }

        const seenIds = [];

        const summary = {
            equipmentId,
            skipped: false,
            discovered: peers.length,
            active: 0,
            stale: 0,
            neverConnected: 0,
            disabled: 0,
            unknown: 0,
            missing: 0,
            metricsStored: 0,
            collectedAt
        };

        for (const peer of peers) {
            const networkInterface =
                interfaceMap.get(peer.interfaceName);

            if (!networkInterface) {
                throw new Error(
                    'Interface WireGuard ainda não descoberta.'
                );
            }

            const status =
                networkInterface.disabled
                    ? 'disabled'
                    : peer.status;

            
const previousResult = await client.query(`
    SELECT
        rx_bytes,
        tx_bytes,
        last_seen_at,
        present,
        status
    FROM monitoring_wireguard_peers
    WHERE equipment_id = $1
      AND interface_id = $2
      AND public_key = $3
    FOR UPDATE
`, [
    equipmentId,
    networkInterface.id,
    peer.publicKey
]);

const previous =
    previousResult.rows[0] ?? null;

if (
    previous &&
    new Date(previous.last_seen_at).getTime() >=
        new Date(collectedAt).getTime()
) {
    throw new Error(
        'Observação WireGuard fora de ordem.'
    );
}

            const result = await client.query(`
                INSERT INTO monitoring_wireguard_peers (
                    equipment_id,
                    interface_id,
                    routeros_id,
                    public_key,
                    name,
                    comment,
                    allowed_addresses,
                    endpoint_address,
                    endpoint_port,
                    current_endpoint_address,
                    current_endpoint_port,
                    persistent_keepalive_seconds,
                    last_handshake_at,
                    handshake_age_seconds,
                    rx_bytes,
                    tx_bytes,
                    disabled,
                    status,
                    present,
                    first_seen_at,
                    last_seen_at
                )
                VALUES (
                    $1, $2, $3, $4, $5, $6,
                    $7, $8, $9, $10, $11, $12,
                    $13, $14, $15, $16, $17, $18,
                    TRUE, $19, $19
                )

                ON CONFLICT (
                    equipment_id,
                    interface_id,
                    public_key
                )

                DO UPDATE SET
                    routeros_id =
                        EXCLUDED.routeros_id,

                    name = EXCLUDED.name,

                    comment = EXCLUDED.comment,

                    allowed_addresses =
                        EXCLUDED.allowed_addresses,

                    endpoint_address =
                        EXCLUDED.endpoint_address,

                    endpoint_port =
                        EXCLUDED.endpoint_port,

                    current_endpoint_address =
                        EXCLUDED.current_endpoint_address,

                    current_endpoint_port =
                        EXCLUDED.current_endpoint_port,

                    persistent_keepalive_seconds =
                        EXCLUDED.persistent_keepalive_seconds,

                    last_handshake_at =
                        EXCLUDED.last_handshake_at,

                    handshake_age_seconds =
                        EXCLUDED.handshake_age_seconds,

                    rx_bytes = EXCLUDED.rx_bytes,

                    tx_bytes = EXCLUDED.tx_bytes,

                    disabled = EXCLUDED.disabled,

                    status = EXCLUDED.status,

                    present = TRUE,

                    last_seen_at =
                        EXCLUDED.last_seen_at

                RETURNING id
            `, [
                equipmentId,
                networkInterface.id,
                peer.routerosId,
                peer.publicKey,
                peer.name,
                peer.comment,
                peer.allowedAddresses,
                peer.endpointAddress,
                peer.endpointPort,
                peer.currentEndpointAddress,
                peer.currentEndpointPort,
                peer.persistentKeepaliveSeconds,
                peer.lastHandshakeAt,
                peer.handshakeAgeSeconds,
                peer.rxBytes,
                peer.txBytes,
                peer.disabled,
                status,
                collectedAt
            ]);

            seenIds.push(result.rows[0].id);


summary.metricsStored += await storePeerMetrics(
    client,
    {
        equipmentId,
        interfaceId: networkInterface.id,
        peerId: result.rows[0].id,
        peer,
        previous,
        status,
        collectedAt,
        intervalSeconds: Number(
            settings.rows[0].wireguard_interval_seconds
        )
    }
);


            if (status === 'never_connected') {
                summary.neverConnected++;
            } else {
                summary[status]++;
            }
        }

        // Peers ausentes não são excluídos.
        // Preservamos sua identidade e configurações.

        const missing = await client.query(`
            UPDATE monitoring_wireguard_peers
            SET
                present = FALSE,
                status = 'unknown'
            WHERE equipment_id = $1
              AND present = TRUE
              AND NOT (
                  id = ANY($2::BIGINT[])
              )
        `, [
            equipmentId,
            seenIds
        ]);

        summary.missing = missing.rowCount;

        await client.query('COMMIT');

        return summary;

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;

    } finally {
        client.release();
    }
}

module.exports = {
    HANDSHAKE_ACTIVE_SECONDS,
    parseBoolean,
    parseCounter,
    parsePort,
    parseDuration,
    parseAllowedAddresses,
    isValidPublicKey,
    classifyPeer,
    normalizePeer,
    calculateRate,
    collectWireGuard
};
