const { createProvisioningService } = require('./provisioningService');
const { ProvisioningError } = require('./provisioningValidation');

const params = {
    type: 'object', required: ['id'], additionalProperties: false,
    properties: { id: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' } }
};

module.exports = async function provisioningRoutes(app, {
    pool, service = createProvisioningService(pool),
    operatorIds = process.env.PROVISIONING_USER_IDS || ''
} = {}) {
    const operators = new Set(operatorIds.split(',').map(value => value.trim()).filter(Boolean));
    const options = (schema = {}, max = 30) => ({
        preHandler: app.authenticate,
        schema,
        config: { rateLimit: { max, timeWindow: '1 minute', hook: 'preHandler',
            keyGenerator: request => String(request.user?.sub ?? request.ip) } }
    });
    const actor = request => ({ userId: String(request.user.sub), ipAddress: request.ip });
    const guarded = handler => async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        if (!operators.has(String(request.user?.sub))) {
            return reply.code(403).send({ error: 'Provisionamento não autorizado.' });
        }
        try {
            return await handler(request, reply);
        } catch (error) {
            if (error instanceof ProvisioningError) {
                return reply.code(error.statusCode).send({ error: error.message, code: error.code });
            }
            if (error.code === '55P03' || error.code === '40P01' || error.code === '40001') {
                return reply.code(409).send({ error: 'Operação concorrente. Tente novamente.' });
            }
            // Never log request bodies, tokens, SQL parameters or DB error details.
            request.log.error({ code: error.code || 'PROVISIONING_ERROR' }, 'Falha no provisionamento');
            return reply.code(500).send({ error: 'Não foi possível concluir o provisionamento.' });
        }
    };

    app.post('/provisioning/reservations', options({ body: {
        type: 'object', additionalProperties: false, required: ['name'],
        properties: {
            name: { type: 'string', minLength: 1, maxLength: 150 },
            description: { type: 'string', maxLength: 2000 }
        }
    } }, 10), guarded(async (request, reply) => {
        const result = await service.reserve(request.body, actor(request));
        return reply.code(201).send(result);
    }));

    app.get('/provisioning/reservations', options({ querystring: {
        type: 'object', additionalProperties: false,
        properties: {
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
            offset: { type: 'integer', minimum: 0, maximum: 10000, default: 0 }
        }
    } }), guarded(request => service.list(request.query)));

    app.get('/provisioning/reservations/:id', options({ params }), guarded(async (request, reply) => {
        const row = await service.get(request.params.id);
        return row ?? reply.code(404).send({ error: 'Reserva não encontrada.' });
    }));

    app.delete('/provisioning/reservations/:id', options({ params }, 10),
        guarded(request => service.cancel(request.params.id, actor(request))));
};
