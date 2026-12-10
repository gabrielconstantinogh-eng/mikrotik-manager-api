'use strict';

const { validateId, validatePublicKey } = require('../provisioning/provisioningValidation');
const { hashGatewayTicket, gatewayPort } = require('./gatewayContract');
const { isIPv4 } = require('node:net');

function validateTarget(value) {
    if (!value || typeof value !== 'object') throw new Error('Invalid gateway target');
    const id = validateId(value.id);
    const equipmentId = validateId(value.equipmentId);
    const reservationId = validateId(value.reservationId);
    const port = gatewayPort(value.protocol);
    const host = value.host;
    if (value.port !== port || !isIPv4(host) || !host.startsWith('10.10.0.')
        || Number(host.split('.')[3]) < 4 || Number(host.split('.')[3]) > 254) {
        throw new Error('Invalid gateway destination');
    }
    const wgPublicKey = validatePublicKey(value.wgPublicKey);
    if (value.protocol === 'ssh' && (typeof value.sshFingerprint !== 'string'
        || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(value.sshFingerprint))) {
        throw new Error('Invalid SSH fingerprint');
    }
    if (value.protocol === 'winbox' && value.sshFingerprint !== null) {
        throw new Error('Unexpected SSH fingerprint');
    }
    if (typeof value.deadlineAt !== 'string' || !Number.isFinite(Date.parse(value.deadlineAt))) {
        throw new Error('Invalid gateway deadline');
    }
    return Object.freeze({ id, equipmentId, reservationId, host, port, wgPublicKey,
        protocol: value.protocol, sshFingerprint: value.sshFingerprint, deadlineAt: value.deadlineAt });
}

function createTransportRepository(pool) {
    if (!pool || typeof pool.query !== 'function') throw new TypeError('Gateway pool required');
    async function end(id, reason) {
        validateId(id);
        if (!['closed','revoked','expired','transport_error','idle','shutdown'].includes(reason)) {
            throw new TypeError('Invalid end reason');
        }
        const r = await pool.query('SELECT public.mkm_gateway_end($1::bigint,$2::text) AS ended', [id, reason]);
        if (r.rowCount !== 1 || typeof r.rows[0]?.ended !== 'boolean') throw new Error('Invalid end receipt');
        return r.rows[0].ended;
    }
    return {
        async claim({ actorId, authSessionId, ticket }) {
            const args = [validateId(actorId), validateId(authSessionId), hashGatewayTicket(ticket)];
            const r = await pool.query('SELECT public.mkm_gateway_claim($1::bigint,$2::bigint,$3::bytea) AS target', args);
            if (r.rowCount !== 1) throw new Error('Invalid claim receipt');
            const value = r.rows[0]?.target;
            if (value === null) return null;
            try { return validateTarget(value); }
            catch (error) {
                // A committed claim with malformed metadata cannot be used.
                try { await end(value?.id, 'transport_error'); } catch {}
                throw error;
            }
        },
        async live(id) {
            const r = await pool.query('SELECT public.mkm_gateway_live($1::bigint) AS allowed', [validateId(id)]);
            if (r.rowCount !== 1 || typeof r.rows[0]?.allowed !== 'boolean') throw new Error('Invalid live receipt');
            return r.rows[0].allowed;
        },
        end
    };
}

module.exports = { createTransportRepository, validateTarget };
