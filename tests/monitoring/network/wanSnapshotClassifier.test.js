const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyWanSnapshot } = require('../../../src/modules/monitoring/network/wanSnapshotClassifier');

const observedAt = '2026-12-15T12:00:00.000Z';
const options = { nowMs: Date.parse(observedAt) + 1000 };
function fixture() {
    return { equipmentStatus: 'online', topology: 'ipv4_simple_failover',
        routeScopeVerified: true, observedAt,
        links: [
            { interfaceId: '1', classification: 'wan_primary', observedAt,
                activeMainRoute: true, operationalStatus: 'up', pathVerified: true,
                internetStatus: 'online', packetLoss: 0 },
            { interfaceId: '2', classification: 'wan_secondary', observedAt,
                activeMainRoute: false, operationalStatus: 'up', pathVerified: true,
                internetStatus: 'online', packetLoss: 0 }
        ] };
}
function classify(change) {
    const snapshot = fixture();
    change(snapshot);
    return classifyWanSnapshot(snapshot, options);
}
test('primary active', () => assert.equal(classify(() => {}).state, 'primary_active'));
test('secondary active with primary failure', () => {
    const result = classify(s => {
        Object.assign(s.links[0], { activeMainRoute: false, internetStatus: 'offline', packetLoss: 100 });
        s.links[1].activeMainRoute = true;
    });
    assert.equal(result.state, 'secondary_active');
    assert.equal(result.activeInterfaceId, '2');
});
test('both links unavailable', () => assert.equal(classify(s => {
    for (const link of s.links) Object.assign(link, { operationalStatus: 'down', activeMainRoute: false });
}).state, 'all_links_unavailable'));
for (const [name, mutate] of [
    ['unverified path', s => { s.links[0].pathVerified = false; }],
    ['unverified routing scope', s => { s.routeScopeVerified = false; }],
    ['management offline', s => { s.equipmentStatus = 'offline'; }],
    ['multiple active routes', s => { s.links[1].activeMainRoute = true; }],
    ['no active route', s => { s.links[0].activeMainRoute = false; }],
    ['secondary active without primary failure', s => { s.links[0].activeMainRoute = false; s.links[1].activeMainRoute = true; }],
    ['duplicate ID', s => { s.links[1].interfaceId = '1'; }],
    ['different observation times', s => { s.links[1].observedAt = '2026-12-15T11:59:59.000Z'; }],
    ['inconsistent probe', s => { s.links[0].packetLoss = 100; }],
    ['disabled interface', s => { s.links[0].operationalStatus = 'disabled'; }],
    ['unsupported topology', s => { s.topology = 'ecmp'; }],
    ['stale snapshot', s => { s.observedAt = '2026-12-15T11:00:00.000Z'; }],
    ['future observation', s => { s.observedAt = '2026-12-15T12:01:00.000Z'; }],
    ['missing link', s => { s.links.pop(); }]
]) {
    test(name, () => assert.equal(classify(mutate).state, 'unknown'));
}
