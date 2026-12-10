'use strict';

const { validateId } = require('../provisioning/provisioningValidation');
const { hashGatewayTicket } = require('./gatewayContract');

const MAX_HANDSHAKE_BYTES = 256;

// Private Unix socket protocol, exclusively for a trusted local frontend.
// Actor and session must come from verified authentication at that frontend,
// NEVER be copied from an external request body.
function parseHandshake(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length > MAX_HANDSHAKE_BYTES
        || buffer.length === 0 || buffer[buffer.length - 1] !== 10
        || buffer.subarray(0, -1).includes(10) || buffer.some(byte => byte > 127)) {
        throw new Error('Invalid gateway handshake');
    }
    const match = /^MKM1 ([1-9][0-9]{0,18}) ([1-9][0-9]{0,18}) ([A-Za-z0-9_-]{43})\n$/.exec(buffer.toString('ascii'));
    if (!match) throw new Error('Invalid gateway handshake');
    const [, actorId, authSessionId, ticket] = match;
    validateId(actorId);
    validateId(authSessionId);
    hashGatewayTicket(ticket);
    return { actorId, authSessionId, ticket };
}

module.exports = { MAX_HANDSHAKE_BYTES, parseHandshake };
