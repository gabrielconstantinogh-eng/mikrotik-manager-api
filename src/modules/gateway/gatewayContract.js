'use strict';

const { randomBytes, createHash } = require('node:crypto');
const { validateId } = require('../provisioning/provisioningValidation');

const TICKET_TTL_SECONDS = 60;
const IDLE_TIMEOUT_SECONDS = 15 * 60;
const MAX_SESSION_SECONDS = 8 * 60 * 60;
const PROTOCOL_PORTS = Object.freeze({ winbox: 8291, ssh: 22 });

function validateGatewayRequest(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).length !== 2
        || !Object.hasOwn(body, 'equipmentId')
        || !Object.hasOwn(body, 'protocol')) {
        throw new TypeError('Invalid gateway request');
    }
    const equipmentId = validateId(body.equipmentId);
    const protocol = body.protocol;
    if (typeof protocol !== 'string' || !Object.hasOwn(PROTOCOL_PORTS, protocol)) {
        throw new TypeError('Invalid gateway protocol');
    }
    return { equipmentId, protocol };
}

function gatewayPort(protocol) {
    if (typeof protocol !== 'string' || !Object.hasOwn(PROTOCOL_PORTS, protocol)) {
        throw new TypeError('Invalid gateway protocol');
    }
    return PROTOCOL_PORTS[protocol];
}

function hashGatewayTicket(ticket) {
    if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ticket)
        || Buffer.from(ticket, 'base64url').toString('base64url') !== ticket) {
        throw new TypeError('Invalid gateway ticket');
    }
    return createHash('sha256').update(ticket, 'ascii').digest();
}

function issueGatewayTicket() {
    const ticket = randomBytes(32).toString('base64url');
    return { ticket, hash: hashGatewayTicket(ticket) };
}

module.exports = {
    TICKET_TTL_SECONDS, IDLE_TIMEOUT_SECONDS, MAX_SESSION_SECONDS,
    validateGatewayRequest, gatewayPort, hashGatewayTicket, issueGatewayTicket
};
