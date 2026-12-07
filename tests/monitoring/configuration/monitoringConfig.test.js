
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Fastify = require('fastify');

const monitoringRoutes = require(
    '../../../src/modules/monitoring/routes/monitoringRoutes'
);

const MonitoringScheduler = require(
    '../../../src/modules/monitoring/engine/monitoringScheduler'
);

const {
    equipmentLockKey,
    lockConfigWrite
} = require(
    '../../../src/modules/monitoring/configuration/monitoringConfigGuard'
);

const {
    validateSettings,
    validateInterfacePatch,
    createMonitoringConfigService
} = require(
    '../../../src/modules/monitoring/configuration/monitoringConfigService'
);

const ACTOR = {
    userId: '7',
    ipAddress: '127.0.0.1'
};

const SETTINGS = {
    enabled: true,
    restPort: 8443,
    username: 'mkmanager-monitor'
};


// 1. Validação estrita de configurações.

test('Rejeita configurações incompletas e campos não autorizados', () => {
    for (const data of [
        {},
        { ...SETTINGS, enabled: 'true' },
        { ...SETTINGS, restPort: '8443' },
        { ...SETTINGS, restPort: 65536 },
        { ...SETTINGS, username: 'a:b' },
        { ...SETTINGS, password: '' },
        { ...SETTINGS, password: null },
        { ...SETTINGS, password: 123 },
        { ...SETTINGS, status: 'online' }
    ]) {
        assert.throws(
            () => validateSettings(data),
            { code: 'INVALID_MONITOR_CONFIG' }
        );
    }

    assert.deepEqual(
        validateSettings(SETTINGS),
        SETTINGS
    );
});


// 2. Classificação e alertas.

test('Valida atualização parcial de interfaces', () => {
    assert.deepEqual(
        validateInterfacePatch({
            alerts_enabled: false
        }),
        { alerts_enabled: false }
    );

    for (const data of [
        {},
        { classification: 'invalid' },
        { alerts_enabled: 'false' },
        { running: true },
        { rx_bytes: '0' }
    ]) {
        assert.throws(
            () => validateInterfacePatch(data),
            { code: 'INVALID_MONITOR_CONFIG' }
        );
    }
});


// 3. Lock individual.

test('Utiliza chaves negativas e rejeita configuração concorrente', async () => {
    assert.equal(equipmentLockKey('42'), '-42');

    await assert.rejects(
        lockConfigWrite({
            async query(sql, params) {
                assert.match(
                    sql,
                    /pg_try_advisory_xact_lock/
                );

                assert.deepEqual(params, ['-42']);

                return {
                    rows: [{ acquired: false }]
                };
            }
        }, '42'),

        { code: 'MONITOR_CONFIG_BUSY' }
    );
});


// 4. Projeção pública e auditoria.

test('Encaminha ator autenticado sem retornar credenciais', async () => {
    const database = {};

    const service =
        createMonitoringConfigService(
            database,

            async (id, data, dependencies) => {
                assert.equal(id, '42');

                assert.deepEqual(
                    data,
                    SETTINGS
                );

                assert.equal(
                    dependencies.database,
                    database
                );

                assert.deepEqual(
                    dependencies.actor,
                    ACTOR
                );

                return {
                    equipment_id: '42',
                    enabled: true,
                    rest_port: 8443,
                    username: SETTINGS.username,

                    has_password: true,
                    password: 'test-secret',
                    password_ciphertext: Buffer.alloc(8)
                };
            }
        );

    const result = await service.updateSettings(
        '42',
        SETTINGS,
        ACTOR
    );

    assert.equal(result.has_password, true);
    assert.equal(result.configured, true);

    assert.equal(
        Object.hasOwn(result, 'password'),
        false
    );

    assert.equal(
        Object.hasOwn(result, 'password_ciphertext'),
        false
    );
});


// Harness HTTP isolado.

async function createApp(t, options = {}) {
    const app = Fastify({ logger: false });

    const realPool = require(
        '../../../src/config/database'
    );

    const realCalls = [];
    const calls = [];

    for (const method of ['query', 'connect']) {
        t.mock.method(realPool, method, async () => {
            realCalls.push(method);
            throw new Error('UNEXPECTED_DATABASE_ACCESS');
        });
    }

    t.after(async () => {
        await app.close();
        assert.deepEqual(realCalls, []);
    });

    app.decorate(
        'authenticate',
        async function (request, reply) {
            if (
                request.headers.authorization !==
                'Bearer test-token'
            ) {
                return reply.code(401).send({
                    error: 'Não autorizado.'
                });
            }

            request.user = { sub: '7' };
        }
    );

    const configService = {
        async getSettings(id) {
            calls.push({ id });

            return id === '42'
                ? {
                    equipment_id: id,
                    configured: false,
                    enabled: false,
                    has_password: false
                }
                : null;
        },

        async updateSettings(id, data, actor) {
            validateSettings(data);

            calls.push({ id, actor });

            if (options.busy) {
                throw Object.assign(
                    new Error('Coleta em andamento.'),
                    { code: 'MONITOR_CONFIG_BUSY' }
                );
            }

            return {
                equipment_id: id,
                enabled: data.enabled,
                has_password: true
            };
        },

        async updateInterface(id, data, actor) {
            validateInterfacePatch(data);

            calls.push({ id, actor });

            return id === '8'
                ? { interface_id: id, ...data }
                : null;
        }
    };

    await app.register(
        monitoringRoutes,
        { configService }
    );

    await app.ready();

    return {
        calls,

        request(
            method,
            url,
            payload,
            authenticated = true
        ) {
            return app.inject({
                method,
                url,
                payload,

                headers: authenticated
                    ? {
                        authorization:
                            'Bearer test-token'
                    }
                    : {}
            });
        }
    };
}

const SETTINGS_URL =
    '/monitoring/equipments/42/settings';


// 5. Segurança.

test('Protege as três rotas de configuração', async t => {
    const h = await createApp(t);

    for (const [method, url, body] of [
        ['GET', SETTINGS_URL, undefined],
        ['PUT', SETTINGS_URL, SETTINGS],

        [
            'PATCH',
            '/monitoring/interfaces/8',
            { classification: 'lan' }
        ]
    ]) {
        const response = await h.request(
            method, url, body, false
        );

        assert.equal(response.statusCode, 401);
    }

    assert.deepEqual(h.calls, []);
});


// 6. Configuração inexistente.

test('Diferencia equipamento não configurado de inexistente', async t => {
    const h = await createApp(t);

    const response = await h.request(
        'GET',
        SETTINGS_URL
    );

    assert.equal(response.statusCode, 200);
    assert.equal(response.json().configured, false);

    const missing = await h.request(
        'GET',
        '/monitoring/equipments/99/settings'
    );

    assert.equal(missing.statusCode, 404);
});


// 7. Atualizações autenticadas.

test('Atualiza configurações e interfaces com ator autenticado', async t => {
    const h = await createApp(t);

    const settings = await h.request(
        'PUT',
        SETTINGS_URL,
        SETTINGS
    );

    assert.equal(settings.statusCode, 200);
    assert.equal(settings.json().has_password, true);

    const networkInterface = await h.request(
        'PATCH',
        '/monitoring/interfaces/8',
        { classification: 'wan_primary' }
    );

    assert.equal(networkInterface.statusCode, 200);

    assert.equal(
        networkInterface.json().classification,
        'wan_primary'
    );

    assert.ok(h.calls.every(
        call => call.actor.userId === '7'
    ));
});


// 8. Validação e conflitos HTTP.

test('Retorna HTTP 400 ou 409 conforme o erro de configuração', async t => {
    const h = await createApp(t, {
        busy: true
    });

    const invalid = await h.request(
        'PUT',
        SETTINGS_URL,
        { ...SETTINGS, enabled: 'true' }
    );

    assert.equal(invalid.statusCode, 400);

    const busy = await h.request(
        'PUT',
        SETTINGS_URL,
        SETTINGS
    );

    assert.equal(busy.statusCode, 409);
});


// 9. Scheduler respeita lock ocupado.

test('Scheduler ignora equipamento com configuração em andamento', async () => {
    const scheduler = new MonitoringScheduler({
        async acquireMonitoringLock() {
            return null;
        },

        async listEnabledEquipments() {
            assert.fail('Consulta não deveria ocorrer.');
        }
    });

    scheduler.running = true;

    scheduler.monitorEquipment = async () => {
        assert.fail('Coleta não deveria ocorrer.');
    };

    await scheduler.monitorEquipmentWithLock({
        equipment_id: '42'
    });
});


// 10. Configuração atual e liberação do lock.

test('Scheduler recarrega configuração e libera lock mesmo após erro', async () => {
    const current = {
        equipment_id: '42',
        name: 'CONFIG-ATUAL'
    };

    let released = false;

    const scheduler = new MonitoringScheduler({
        async acquireMonitoringLock(
            database,
            onLost,
            key
        ) {
            assert.equal(key, '-42');

            return {
                async release() {
                    released = true;
                }
            };
        },

        async listEnabledEquipments(id) {
            assert.equal(id, '42');
            return [current];
        }
    });

    scheduler.running = true;

    scheduler.monitorEquipment = async equipment => {
        assert.equal(equipment, current);
        throw new Error('Falha simulada.');
    };

    await assert.rejects(
        scheduler.monitorEquipmentWithLock({
            equipment_id: '42',
            name: 'CONFIG-ANTIGA'
        }),
        /Falha simulada/
    );

    assert.equal(released, true);
});