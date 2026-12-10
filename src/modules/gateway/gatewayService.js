'use strict';

const { validateId } = require('../provisioning/provisioningValidation');
const { validateGatewayRequest, issueGatewayTicket } = require('./gatewayContract');

const ISSUE_SQL = 'SELECT public.mkm_gateway_issue($1::bigint,$2::bigint,$3::bigint,$4::text,$5::bytea) AS receipt';

function createGatewayService(pool) {
    if (!pool || typeof pool.query !== 'function') throw new TypeError('Gateway pool required');

    return {
        async issue(body, actor) {
            const { equipmentId, protocol } = validateGatewayRequest(body);
            const userId = validateId(actor?.sub);
            const sessionId = validateId(actor?.sid);
            const { ticket, hash } = issueGatewayTicket();
            const result = await pool.query(ISSUE_SQL, [userId, sessionId, equipmentId, protocol, hash]);
            if (result.rowCount !== 1) throw new Error('Invalid gateway database response');
            const receipt = result.rows[0]?.receipt;
            if (receipt === null) return null;
            validateId(receipt?.id);
            if (typeof receipt.expiresAt !== 'string' || !Number.isFinite(Date.parse(receipt.expiresAt))) {
                throw new Error('Invalid gateway receipt');
            }
            // Only SSH receives its public host identity from the trusted
            // database receipt. Never expose target addresses or credentials.
            const response = { id: receipt.id, ticket, expiresAt: new Date(receipt.expiresAt).toISOString() };
            if (protocol === 'ssh') {
                if (typeof receipt.sshFingerprint !== 'string' ||
                    !/^SHA256:[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/.test(receipt.sshFingerprint)) {
                    throw new Error('Invalid SSH host identity');
                }
                response.sshFingerprint = receipt.sshFingerprint;
            }
            return response;
        }
    };
}

module.exports = { createGatewayService, ISSUE_SQL };
