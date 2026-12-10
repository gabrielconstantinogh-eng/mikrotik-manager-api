'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
    TICKET_TTL_SECONDS, IDLE_TIMEOUT_SECONDS, MAX_SESSION_SECONDS,
    validateGatewayRequest, gatewayPort, hashGatewayTicket, issueGatewayTicket
} = require('../../src/modules/gateway/gatewayContract');

test('gateway accepts only a canonical equipment ID and fixed protocol', () => {
    for (const protocol of ['winbox', 'ssh']) {
        assert.deepEqual(validateGatewayRequest({ equipmentId: '9223372036854775807', protocol }),
            { equipmentId: '9223372036854775807', protocol });
    }
    for (const equipmentId of [1, '0', '01', '-1', '1.0', '9223372036854775808', null]) {
        assert.throws(() => validateGatewayRequest({ equipmentId, protocol: 'ssh' }));
    }
    for (const protocol of ['SSH', 'http', 'constructor', '__proto__', null, ['ssh']]) {
        assert.throws(() => validateGatewayRequest({ equipmentId: '1', protocol }));
        assert.throws(() => gatewayPort(protocol));
    }
});

test('gateway refuses caller-controlled routes, identity and lifetime', () => {
    for (const extra of [
        { host: '127.0.0.1' }, { port: 443 }, { reservationId: '2' },
        { userId: '1' }, { sessionId: '1' }, { ttl: 9999 }, { password: 'fake' }
    ]) {
        assert.throws(() => validateGatewayRequest({ equipmentId: '1', protocol: 'ssh', ...extra }));
    }
    for (const body of [null, [], {}, { equipmentId: '1' }, { protocol: 'ssh' }]) {
        assert.throws(() => validateGatewayRequest(body));
    }
    assert.equal(gatewayPort('ssh'), 22);
    assert.equal(gatewayPort('winbox'), 8291);
});

test('tickets are random canonical 256-bit secrets with SHA-256 digests', () => {
    const a = issueGatewayTicket();
    const b = issueGatewayTicket();
    assert.notEqual(a.ticket, b.ticket);
    assert.equal(a.ticket.length, 43);
    assert.equal(Buffer.from(a.ticket, 'base64url').length, 32);
    assert.equal(a.hash.length, 32);
    assert.deepEqual(hashGatewayTicket(a.ticket), a.hash);
    assert.notDeepEqual(a.hash, b.hash);
    for (const invalid of [null, '', 'a'.repeat(42), 'a'.repeat(43), a.ticket + '=', a.ticket + '\n']) {
        assert.throws(() => hashGatewayTicket(invalid));
    }
});

test('initial lifetime constants remain bounded', () => {
    assert.equal(TICKET_TTL_SECONDS, 60);
    assert.equal(IDLE_TIMEOUT_SECONDS, 900);
    assert.equal(MAX_SESSION_SECONDS, 28800);
});
