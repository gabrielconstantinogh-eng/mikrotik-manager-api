// Read-only interpretation of RouterOS /ip/route data.
// Does not attest policy routing, LAN forwarding or probe isolation.
const net = require('node:net');
const { restFlag } = require('./wanRestFlags');

function resolveInterface(gateway, names) {
    if (typeof gateway !== 'string' || gateway.includes(',')) return null;
    if (names.has(gateway)) return gateway;
    const parts = gateway.split('%');
    if (parts.length === 2 && net.isIPv4(parts[0]) && names.has(parts[1])) {
        return parts[1];
    }
    return null;
}

function inspectMainDefaultRoutes(routes, interfaces, { restFlagProfile = null } = {}) {
    const flag = (route, key) => restFlag(route, key, restFlagProfile);
    const unknown = reason => ({ status: 'unknown', interfaceId: null, reason });
    if (!Array.isArray(routes) || !Array.isArray(interfaces) || interfaces.length !== 2 ||
        interfaces.some(i => !i || typeof i.name !== 'string' || !i.name ||
            typeof i.interfaceId !== 'string' || !/^[1-9][0-9]*$/.test(i.interfaceId))) {
        return unknown('invalid_input');
    }
    const names = new Map(interfaces.map(i => [i.name, i.interfaceId]));
    if (names.size !== 2 || new Set(names.values()).size !== 2) return unknown('ambiguous_interfaces');
    if (routes.some(r => !r || typeof r !== 'object' || typeof r['dst-address'] !== 'string')) {
        return unknown('invalid_route');
    }
    const defaults = routes.filter(r => r['dst-address'] === '0.0.0.0/0');
    // Require explicit table and active state; never infer main from missing data.
    if (defaults.some(r => typeof r['routing-table'] !== 'string' || !r['routing-table'])) {
        return unknown('missing_table');
    }
    const main = defaults.filter(r => r['routing-table'] === 'main');
    if (main.some(r => flag(r, 'active') === null || flag(r, 'disabled') === null ||
        (flag(r, 'active') && flag(r, 'disabled')))) return unknown('ambiguous_route_state');
    const active = main.filter(r => flag(r, 'active') && !flag(r, 'disabled'));
    if (active.length === 0) return unknown('no_active_default');
    if (active.length !== 1) return unknown('multiple_active_defaults');
    const route = active[0];
    if (flag(route, 'ecmp') !== false || (route.type !== undefined && route.type !== 'unicast') ||
        ['blackhole', 'unreachable', 'prohibit'].some(k => flag(route, k) === true)) {
        return unknown('unsupported_route');
    }
    if (['blackhole', 'unreachable', 'prohibit'].some(k =>
        Object.hasOwn(route, k) && flag(route, k) === null)) {
        return unknown('ambiguous_route_type');
    }
    const name = resolveInterface(route['immediate-gw'], names);
    if (!name) return unknown('unresolved_next_hop');
    return { status: 'observed', interfaceId: names.get(name), reason: null };
}

module.exports = { inspectMainDefaultRoutes };
