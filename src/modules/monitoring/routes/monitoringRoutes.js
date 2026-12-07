const {
    createMonitoringConfigService
} = require('../configuration/monitoringConfigService');

const {
    createMonitoringEventReadService,
    EVENT_TYPES
} = require('../events/monitoringEventReadService');

const {
    createMonitoringHistoryService
} = require('../history/monitoringHistoryService');


const {
    createMonitoringReadService
} = require('../read/monitoringReadService');

const historyQuerySchema = {
    type: 'object',
    additionalProperties: false,

    required: ['metric', 'from', 'to'],

    properties: {
        metric: {
            type: 'string',
            minLength: 1,
            maxLength: 50
        },

        from: {
            type: 'string',
            maxLength: 24
        },

        to: {
            type: 'string',
            maxLength: 24
        },

        resolution: {
            type: 'string',
            enum: ['raw', '5m', '1h'],
            default: 'raw'
        },

        interface_id: {
            type: 'string',
            pattern: '^[1-9][0-9]*$',
            maxLength: 19
        },

        peer_id: {
            type: 'string',
            pattern: '^[1-9][0-9]*$',
            maxLength: 19
        }
    }
};

const idSchema = {
    type: 'object',

    required: ['id'],

    properties: {
        id: {
            type: 'string',
            pattern: '^[1-9][0-9]*$',
            maxLength: 19
        }
    }
};

const paginationSchema = {
    type: 'object',

    additionalProperties: false,

    properties: {
        limit: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            default: 50
        },

        offset: {
            type: 'integer',
            minimum: 0,
            maximum: 10000,
            default: 0
        }
    }
};

async function monitoringRoutes(
    app,
    options = {}
) {
    const service =
        options.service ??
        createMonitoringReadService();

    const historyService =
        options.historyService ??
        createMonitoringHistoryService();

    const eventService =
        options.eventService ??
        createMonitoringEventReadService();

    const configService =
        options.configService ??
        createMonitoringConfigService();

    app.addHook(
        'onRequest',
        app.authenticate
    );

    app.setErrorHandler(
        (error, request, reply) => {
            const configErrors = {
                INVALID_MONITOR_CONFIG: 400,
                MONITOR_CONFIG_NOT_FOUND: 404,
                MONITOR_CONFIG_BUSY: 409
            };

            if (Object.hasOwn(configErrors, error.code)) {
                return reply
                    .code(configErrors[error.code])
                    .send({
                        error: error.message
                    });
            }

            if ([400, 413, 415].includes(error.statusCode)) {
                return reply.code(error.statusCode).send({
                    error: 'Requisição inválida.'
                });
            }

            if (
                error.validation ||
                [
                    'INVALID_EQUIPMENT_ID',
                    'INVALID_PAGINATION',
                    'INVALID_HISTORY_QUERY',
                    'INVALID_EVENT_QUERY'
                ].includes(error.code)
            ) {
                return reply.code(400).send({
                    error: 'Parâmetros de consulta inválidos.'
                });
            }

            request.log.error({
                code: error.code ??
                    'MONITORING_READ_ERROR'
            }, 'Falha na consulta de monitoramento.');

            return reply.code(500).send({
                error: 'Não foi possível consultar o monitoramento.'
            });
        }
    );

    app.get('/monitoring/overview', {
        schema: {
            querystring: paginationSchema
        }
    }, async request => {
        return service.getOverview(
            request.query
        );
    });

    app.get('/monitoring/equipments/:id', {
        schema: {
            params: idSchema
        }
    }, async (request, reply) => {
        const equipment =
            await service.getEquipment(
                request.params.id
            );

        if (!equipment) {
            return reply.code(404).send({
                error: 'Equipamento não encontrado.'
            });
        }

        return equipment;
    });

    app.get('/monitoring/equipments/:id/interfaces', {
        schema: {
            params: idSchema,
            querystring: paginationSchema
        }
    }, async (request, reply) => {
        const result =
            await service.getInterfaces(
                request.params.id,
                request.query
            );

        if (!result) {
            return reply.code(404).send({
                error: 'Equipamento não encontrado.'
            });
        }

        return result;
    });
    app.get('/monitoring/equipments/:id/links', {
        schema: {
            params: idSchema,
            querystring: paginationSchema
        }
    }, async (request, reply) => {
        const result = await service.getLinks(
            request.params.id,
            request.query
        );

        if (!result) {
            return reply.code(404).send({
                error: 'Equipamento não encontrado.'
            });
        }

        return result;
    });

    app.get('/monitoring/equipments/:id/wireguard', {
        schema: {
            params: idSchema,
            querystring: paginationSchema
        }
    }, async (request, reply) => {
        const result = await service.getWireGuard(
            request.params.id,
            request.query
        );

        if (!result) {
            return reply.code(404).send({
                error: 'Equipamento não encontrado.'
            });
        }

        return result;
    });

    app.get('/monitoring/equipments/:id/metrics', {
        schema: {
            params: idSchema,
            querystring: historyQuerySchema
        }
    }, async (request, reply) => {
        const result =
            await historyService.getHistory(
                request.params.id,
                request.query
            );

        if (!result) {
            return reply.code(404).send({
                error: 'Equipamento, interface ou peer não encontrado.'
            });
        }

        return result;
    });

    app.get('/monitoring/events', {
        schema: {
            querystring: {
                type: 'object',
                additionalProperties: false,

                properties: {
                    ...paginationSchema.properties,

                    equipment_id:
                        idSchema.properties.id,

                    interface_id:
                        idSchema.properties.id,

                    status: {
                        type: 'string',
                        enum: [
                            'all',
                            'open',
                            'resolved'
                        ],
                        default: 'all'
                    },

                    severity: {
                        type: 'string',
                        enum: [
                            'info',
                            'warning',
                            'critical'
                        ]
                    },

                    event_type: {
                        type: 'string',
                        enum: EVENT_TYPES
                    },

                    from: {
                        type: 'string',
                        maxLength: 24
                    },

                    to: {
                        type: 'string',
                        maxLength: 24
                    }
                }
            }
        }
    }, async request => {
        return eventService.getEvents(
            request.query
        );
    });

    app.get('/monitoring/equipments/:id/settings', {
        schema: {
            params: idSchema
        }
    }, async (request, reply) => {
        const result = await configService.getSettings(
            request.params.id
        );

        if (!result) {
            return reply.code(404).send({
                error: 'Equipamento não encontrado.'
            });
        }

        return result;
    });

    app.put('/monitoring/equipments/:id/settings', {
        bodyLimit: 4096,

        schema: {
            params: idSchema
        }
    }, async (request, reply) => {
        return configService.updateSettings(
            request.params.id,
            request.body,
            {
                userId: request.user.sub,
                ipAddress: request.ip
            }
        );
    });

    app.patch('/monitoring/interfaces/:id', {
        bodyLimit: 4096,

        schema: {
            params: idSchema
        }
    }, async (request, reply) => {
        const result =
            await configService.updateInterface(
                request.params.id,
                request.body,
                {
                    userId: request.user.sub,
                    ipAddress: request.ip
                }
            );

        if (!result) {
            return reply.code(404).send({
                error: 'Interface não encontrada.'
            });
        }

        return result;
    });

}

module.exports = monitoringRoutes;