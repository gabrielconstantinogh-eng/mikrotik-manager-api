const equipmentService = require('../../../services/equipmentService');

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

const equipmentProperties = {
    name: {
        type: 'string',
        minLength: 1,
        maxLength: 150,
        pattern: '\\S'
    },
    host: {
        type: 'string',
        minLength: 1,
        maxLength: 255,
        pattern: '\\S'
    },
    port: {
        type: 'integer',
        minimum: 1,
        maximum: 65535
    },
    username: {
        type: 'string',
        minLength: 1,
        maxLength: 150,
        pattern: '\\S'
    },
    description: {
        type: 'string',
        maxLength: 2000
    },
    favorite: {
        type: 'boolean'
    },
    password: {
        anyOf: [
            { type: 'string', maxLength: 256 },
            { type: 'null' }
        ]
    }
};

const createSchema = {
    body: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'host', 'username'],
        properties: equipmentProperties
    }
};

const updateSchema = {
    body: {
        type: 'object',
        additionalProperties: false,
        minProperties: 1,
        properties: equipmentProperties
    }
};

async function equipmentRoutes(app) {
    const authenticated = {
        preHandler: [app.authenticate]
    };

    // Listar equipamentos
    app.get('/equipments', authenticated, async () => {
        return equipmentService.listEquipments();
    });

    // Consultar equipamento
    app.get('/equipments/:id', {
        ...authenticated,
        schema: {
            params: idSchema
        }
    }, async (request, reply) => {
        const equipment = await equipmentService.getEquipmentById(
            request.params.id
        );

        if (!equipment) {
            return reply.code(404).send({
                error: 'Equipamento não encontrado.'
            });
        }

        return equipment;
    });

    // Cadastrar equipamento
    app.post('/equipments', {
        ...authenticated,
        schema: createSchema
    }, async (request, reply) => {
        const equipment = await equipmentService.createEquipment(
            request.body,
            {
                userId: request.user.sub,
                ipAddress: request.ip
            }
        );

        return reply.code(201).send(equipment);
    });

    // Atualizar equipamento
    app.put('/equipments/:id', {
        ...authenticated,
        schema: {
            ...updateSchema,
            params: idSchema
        }
    }, async (request, reply) => {
        const equipment = await equipmentService.updateEquipment(
            request.params.id,
            request.body,
            {
                userId: request.user.sub,
                ipAddress: request.ip
            }
        );

        if (!equipment) {
            return reply.code(404).send({
                error: 'Equipamento não encontrado.'
            });
        }

        return equipment;
    });

    // Excluir equipamento
    app.delete('/equipments/:id', {
        ...authenticated,
        schema: {
            params: idSchema
        }
    }, async (request, reply) => {
        const deleted = await equipmentService.deleteEquipment(
            request.params.id,
            {
                userId: request.user.sub,
                ipAddress: request.ip
            }
        );

        if (!deleted) {
            return reply.code(404).send({
                error: 'Equipamento não encontrado.'
            });
        }

        return reply.code(204).send();
    }),

        // Recuperar credenciais para conexão WinBox
        app.get('/equipments/:id/credentials', {
            ...authenticated,
            schema: {
                params: idSchema
            }
        }, async (request, reply) => {
            const credentials = await equipmentService.getEquipmentCredentials(
                request.params.id
            );
    
            if (!credentials) {
                return reply.code(404).send({
                    error: 'Equipamento não encontrado.'
                });
            }
    
            return credentials;
        });
}

module.exports = equipmentRoutes;
