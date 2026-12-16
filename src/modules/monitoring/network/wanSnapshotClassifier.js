// Pure, experimental classifier. No collection, route changes or runtime wiring.
// The caller must supply independently verified evidence; current probes do not.
const { isFreshObservation } = require('../utils/observationFreshness');

function classifyWanSnapshot(snapshot, { nowMs, maxAgeMs = 60000 } = {}) {
    const unknown = reason => ({ state: 'unknown', activeInterfaceId: null, reason });
    if (!snapshot || snapshot.equipmentStatus !== 'online' ||
        snapshot.topology !== 'ipv4_simple_failover' ||
        snapshot.routeScopeVerified !== true ||
        !isFreshObservation(snapshot.observedAt, nowMs, maxAgeMs)) {
        return unknown('insufficient_snapshot_evidence');
    }
    const links = snapshot.links;
    if (!Array.isArray(links) || links.length !== 2 ||
        links.some(link => !link || typeof link.interfaceId !== 'string' ||
            !/^[1-9][0-9]*$/.test(link.interfaceId) ||
            !isFreshObservation(link.observedAt, nowMs, maxAgeMs) ||
            new Date(link.observedAt).getTime() !== new Date(snapshot.observedAt).getTime() ||
            typeof link.activeMainRoute !== 'boolean')) {
        return unknown('invalid_link_evidence');
    }
    const primary = links.find(link => link.classification === 'wan_primary');
    const secondary = links.find(link => link.classification === 'wan_secondary');
    if (!primary || !secondary || primary.interfaceId === secondary.interfaceId) {
        return unknown('ambiguous_links');
    }
    const health = link => {
        if (link.operationalStatus === 'down') return 'unavailable';
        if (link.operationalStatus !== 'up' || link.pathVerified !== true) return 'unknown';
        if (link.internetStatus === 'offline' && link.packetLoss === 100) return 'unavailable';
        if (link.internetStatus === 'online' && link.packetLoss === 0) return 'available';
        return 'unknown';
    };
    const p = health(primary), s = health(secondary);
    const active = links.filter(link => link.activeMainRoute);
    if (active.length > 1) return unknown('multiple_active_routes');
    if (p === 'unavailable' && s === 'unavailable') {
        return { state: 'all_links_unavailable', activeInterfaceId: null, reason: null };
    }
    if (active.length !== 1) return unknown('no_active_route');
    if (active[0] === primary && p === 'available') {
        return { state: 'primary_active', activeInterfaceId: primary.interfaceId, reason: null };
    }
    if (active[0] === secondary && p === 'unavailable' && s === 'available') {
        return { state: 'secondary_active', activeInterfaceId: secondary.interfaceId, reason: null };
    }
    return unknown('route_health_not_confirmed');
}

module.exports = { classifyWanSnapshot };
