'use strict';

const { validateId } = require('../provisioning/provisioningValidation');
const { validateGatewayRequest } = require('./gatewayContract');
const { createGatewayService } = require('./gatewayService');

async function gatewayRoutes(app, { pool } = {}) {
    const service = createGatewayService(pool);
    app.post('/gateway/tickets', {
        bodyLimit: 1024,
        logLevel: 'silent',
        onRequest: async (_request, reply) => {
            reply.header('Cache-Control', 'no-store');
        },
        preHandler: app.authenticate,
        config: {
            rateLimit: {
                max: 10,
                timeWindow: '1 minute',
                hook: 'preHandler',
                keyGenerator: request => String(request.user?.sub ?? request.ip)
            }
        }
    }, async (request, reply) => {
        // Manual strict validation: Fastify/Ajv defaults may coerce types
        // or remove unknown fields. Reject them rather than normalize.
        try {
            validateId(request.user?.sub);
            validateId(request.user?.sid);
        } catch {
            return reply.code(401).send({ error: 'GATEWAY_AUTH_REQUIRED' });
        }
        if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
            return reply.code(415).send({ error: 'GATEWAY_JSON_REQUIRED' });
        }
        try {
            validateGatewayRequest(request.body);
        } catch {
            return reply.code(400).send({ error: 'GATEWAY_INVALID_REQUEST' });
        }
        try {
            const result = await service.issue(request.body, request.user);
            if (!result) return reply.code(403).send({ error: 'GATEWAY_DENIED' });
            return reply.code(201).send(result);
        } catch {
            // Do not log raw database errors, parameters, tickets or bodies.
            return reply.code(503).send({ error: 'GATEWAY_UNAVAILABLE' });
        }
    });
}

module.exports = gatewayRoutes;
