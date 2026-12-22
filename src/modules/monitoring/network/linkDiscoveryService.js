const net = require('node:net');
const { inspectMainDefaultRoutes } = require('./wanRouteEvidence');
const { discoverProbePolicy } = require('./wanPolicyDiscovery');

const pool = require('../../../config/database');

const {
    RouterOSRestClient
} = require('../../../integrations/routeros/routerosRestClient');

const {
    getMonitoringCredentials
} = require('../configuration/monitoringRepository');

function isTrue(value) {
    return value === true || value === 'true';
}

function isFalse(value) {
    return value === false || value === 'false';
}

function extractIPv4(address) {
    if (typeof address !== 'string') {
        return null;
    }

    const ip = address.split('/')[0];

    return net.isIP(ip) === 4 ? ip : null;
}

function getInterfaceAddresses(addresses, interfaceName) {
    const matches = addresses
        .filter(address =>
            !isTrue(address.disabled) &&
            !isTrue(address.invalid) &&
            (
                address['actual-interface'] ||
                address.interface
            ) === interfaceName
        )
        .map(address => extractIPv4(address.address))
        .filter(Boolean);

    return [...new Set(matches)];
}

function routeUsesInterface(route, interfaceName) {
    const immediateGateway = String(
        route['immediate-gw'] ?? ''
    );

    const gateway = String(
        route.gateway ?? ''
    );

    const gateways = [
        ...immediateGateway.split(','),
        ...gateway.split(',')
    ].map(value => value.trim());

    return gateways.some(value =>
        value === interfaceName ||
        value.endsWith(`%${interfaceName}`)
    );
}

function normalizeRoute(route) {
    const distance = Number(route.distance);

    return {
        destination: route['dst-address'],
        gateway: route.gateway ?? null,
        immediateGateway:
            route['immediate-gw'] ?? null,
        routingTable:
            route['routing-table'] ?? null,
        distance:
            Number.isFinite(distance)
                ? distance
                : null,
        active: isTrue(route.active),
        dynamic: isTrue(route.dynamic)
    };
}

function discoverLink(link, addresses, routes, liveInterface) {
    const sourceAddresses = getInterfaceAddresses(
        addresses,
        link.name
    );

    const defaultRoutes = routes
        .filter(route =>
            route['dst-address'] === '0.0.0.0/0' &&
            !isTrue(route.disabled)
        );

    const matchingRoutes = defaultRoutes
        .filter(route =>
            routeUsesInterface(route, link.name)
        )
        .map(normalizeRoute)
        .sort((a, b) =>
            (a.distance ?? Infinity) -
            (b.distance ?? Infinity)
        );

    const mainRoutes = matchingRoutes.filter(route => route.routingTable === 'main');
    const preferredRoute =
        mainRoutes.find(route => route.active) ??
        mainRoutes[0] ??
        null;
    // Diagnostic pings may use a dedicated route. Do not label it as main.
    const probeRoute = preferredRoute ??
        matchingRoutes.find(route => route.active) ??
        matchingRoutes[0] ?? null;

    const sourceAddress =
        sourceAddresses.length === 1
            ? sourceAddresses[0]
            : null;

    let discoveryStatus = 'ready';

    if (!liveInterface) {
        discoveryStatus = 'missing';
    } else if (isTrue(liveInterface.disabled)) {
        discoveryStatus = 'disabled';
    } else if (isFalse(liveInterface.running)) {
        discoveryStatus = 'interface_down';
    } else if (!isTrue(liveInterface.running)) {
        discoveryStatus = 'interface_unknown';
    } else if (sourceAddresses.length === 0) {
        discoveryStatus = 'no_ipv4';
    } else if (sourceAddresses.length > 1) {
        discoveryStatus = 'ambiguous_ipv4';
    } else if (!probeRoute) {
        discoveryStatus = 'no_default_route';
    }

    const readyForProbe =
        discoveryStatus === 'ready';

    return {
        interfaceId: String(link.id),
        interfaceName: link.name,
        comment: link.comment,
        classification: link.classification,

        sourceAddress,
        sourceAddresses,

        gateway:
            preferredRoute?.gateway ?? null,

        immediateGateway:
            preferredRoute?.immediateGateway ?? null,

        routingTable:
            preferredRoute?.routingTable ?? null,

        routeDistance:
            preferredRoute?.distance ?? null,

        routeActive:
            preferredRoute?.active ?? false,

        routes: matchingRoutes,

        discoveryStatus,
        readyForProbe,

        // A descoberta não comprova isolamento
        // do tráfego entre múltiplas WANs.
        pathVerified: false
    };
}

async function discoverLinks(equipmentId, { policyDiagnostics = false } = {}) {
    const id = String(equipmentId);

    const credentials =
        await getMonitoringCredentials(id);

    if (!credentials) {
        throw new Error(
            'Credenciais de monitoramento indisponíveis.'
        );
    }

    const result = await pool.query(`
        SELECT
            i.id,
            i.routeros_id,
            i.name,
            i.comment,
            i.classification
        FROM monitoring_interfaces i
        JOIN monitoring_settings s
            ON s.equipment_id = i.equipment_id
        WHERE i.equipment_id = $1
          AND s.enabled = TRUE
          AND i.classification IN (
              'wan_primary',
              'wan_secondary'
          )
        ORDER BY i.id
    `, [id]);

    if (result.rows.length === 0) {
        return {
            equipmentId: id,
            discovered: 0,
            ready: 0,
            links: [],
            collectedAt: new Date().toISOString()
        };
    }

    const client =
        new RouterOSRestClient(credentials);

    const [addresses, routes, interfaceObservation] =
        await Promise.all([
            client.getIpAddresses(),
            client.getRoutes(),
            client.getInterfaces().then(items => ({
                items,
                observedAt: new Date().toISOString()
            }))
        ]);

    const interfaces = interfaceObservation.items;

    if (
        !Array.isArray(addresses) ||
        !Array.isArray(routes) ||
        !Array.isArray(interfaces)
    ) {
        throw new Error(
            'Resposta de descoberta RouterOS inválida.'
        );
    }

    const links = result.rows.map(link => {
        const liveInterface = interfaces.find(
            item =>
                item['.id'] === link.routeros_id &&
                item.name === link.name
        );

        return discoverLink(
            link,
            addresses,
            routes,
            liveInterface
        );
    });

    const mainRouteEvidence = inspectMainDefaultRoutes(routes,
        links.map(link => ({name:link.interfaceName,interfaceId:link.interfaceId})));
    // Scope attestation is not implemented yet. Never promote a candidate.
    const probePolicy = policyDiagnostics && links.length === 2
        ? await discoverProbePolicy(client, links.map(link => ({
            name:link.interfaceName,sourceAddress:link.sourceAddress
        })), {scopeSupported:false,routes})
        : {status:'unknown',reason:'policy_diagnostics_disabled',pathVerified:false};

    return {
        equipmentId: id,
        discovered: links.length,
        mainRouteEvidence,
        probePolicy,

        interfaceObservedAt:
            interfaceObservation.observedAt,

        ready: links.filter(
            link => link.readyForProbe
        ).length,

        links,

        collectedAt: new Date().toISOString()
    };
}

module.exports = {
    discoverLinks,
    discoverLink
};