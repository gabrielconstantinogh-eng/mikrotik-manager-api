
const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
    saveSettings
} = require(
    '../../../src/modules/monitoring/configuration/monitoringRepository'
);

const OLD_CREDENTIAL = {
    ciphertext: Buffer.from('old-ciphertext'),
    nonce: Buffer.alloc(12, 1),
    authTag: Buffer.alloc(16, 2)
};

const NEW_CREDENTIAL = {
    ciphertext: Buffer.from('new-ciphertext'),
    nonce: Buffer.alloc(12, 3),
    authTag: Buffer.alloc(16, 4)
};

function createHarness(t, options = {}) {
    const realPool = require(
        '../../../src/config/database'
    );

    const realCalls = [];

    for (const method of ['query', 'connect']) {
        t.mock.method(realPool, method, async () => {
            realCalls.push(method);

            throw new Error(
                'UNEXPECTED_REAL_DATABASE_ACCESS'
            );
        });
    }

    t.after(() => {
        assert.deepEqual(realCalls, []);
    });

    const queries = [];
    const encryptedPasswords = [];

    let released = false;

    const dependencies = {
        encrypt(password) {
            encryptedPasswords.push(password);

            return NEW_CREDENTIAL;
        },

        database: {
            async connect() {
                return {
                    async query(sql, params) {
                        sql = sql.trim();

                        queries.push({ sql, params });

                        if (
                            sql.includes('FROM equipments')
                        ) {
                            return {
                                rows: [{
                                    id: '42',
                                    host: options.host ??
                                        '10.10.0.2'
                                }]
                            };
                        }

                        if (
                            sql.includes(
                                'FROM monitoring_settings'
                            )
                        ) {
                            return {
                                rows: options.existing
                                    ? [{
                                        password_ciphertext:
                                            OLD_CREDENTIAL.ciphertext,

                                        password_nonce:
                                            OLD_CREDENTIAL.nonce,

                                        password_auth_tag:
                                            OLD_CREDENTIAL.authTag
                                    }]
                                    : []
                            };
                        }

                        if (
                            sql.startsWith(
                                'INSERT INTO monitoring_settings'
                            )
                        ) {
                            if (options.writeError) {
                                throw new Error(
                                    'Falha simulada na gravação'
                                );
                            }

                            return {
                                rows: [{
                                    equipment_id: params[0],
                                    enabled: params[1],
                                    rest_port: params[2],
                                    username: params[3],
                                    has_password:
                                        params[4] !== null
                                }]
                            };
                        }

                        return { rows: [] };
                    },

                    release() {
                        released = true;
                    }
                };
            }
        }
    };

    return {
        dependencies,
        queries,
        encryptedPasswords,

        getWrite() {
            return queries.find(
                query => query.sql.startsWith(
                    'INSERT INTO monitoring_settings'
                )
            );
        },

        isReleased() {
            return released;
        }
    };
}

function settings(overrides = {}) {
    return {
        enabled: true,
        restPort: 8443,
        username: 'mkmanager-monitor',
        ...overrides
    };
}


// 1. Cadastro habilitado com senha

test('Cria configuração habilitada com senha criptografada', async t => {
    const h = createHarness(t);

    const result = await saveSettings(
        '42',
        settings({ password: 'test-password' }),
        h.dependencies
    );

    assert.deepEqual(
        h.encryptedPasswords,
        ['test-password']
    );

    assert.deepEqual(
        h.getWrite().params.slice(4),
        [
            NEW_CREDENTIAL.ciphertext,
            NEW_CREDENTIAL.nonce,
            NEW_CREDENTIAL.authTag
        ]
    );

    assert.equal(result.has_password, true);
    assert.equal(result.enabled, true);
    assert.equal(h.queries.at(-1).sql, 'COMMIT');
    assert.equal(h.isReleased(), true);
});


// 2. Cadastro desabilitado sem senha

test('Permite cadastro desabilitado sem credencial', async t => {
    const h = createHarness(t);

    const result = await saveSettings(
        '42',
        settings({ enabled: false }),
        h.dependencies
    );

    assert.deepEqual(
        h.getWrite().params.slice(4),
        [null, null, null]
    );

    assert.equal(result.has_password, false);
    assert.equal(result.enabled, false);
    assert.deepEqual(h.encryptedPasswords, []);
});


// 3. Atualização sem senha nova

test('Preserva todos os componentes da credencial existente', async t => {
    const h = createHarness(t, {
        existing: true
    });

    const result = await saveSettings(
        '42',
        settings({ restPort: 9443 }),
        h.dependencies
    );

    assert.deepEqual(
        h.getWrite().params.slice(4),
        [
            OLD_CREDENTIAL.ciphertext,
            OLD_CREDENTIAL.nonce,
            OLD_CREDENTIAL.authTag
        ]
    );

    assert.equal(result.rest_port, 9443);
    assert.equal(result.has_password, true);
    assert.deepEqual(h.encryptedPasswords, []);

    const returning = h.getWrite().sql
        .split('RETURNING')[1];

    assert.match(returning, /AS has_password/);
    assert.doesNotMatch(
        returning,
        /password_nonce|password_auth_tag/
    );
});


// 4. Reabilitação com credencial existente

test('Permite habilitar monitoramento reutilizando credencial', async t => {
    const h = createHarness(t, {
        existing: true
    });

    const result = await saveSettings(
        '42',
        settings({ enabled: true }),
        h.dependencies
    );

    assert.equal(result.enabled, true);
    assert.equal(result.has_password, true);

    assert.deepEqual(
        h.getWrite().params.slice(4),
        [
            OLD_CREDENTIAL.ciphertext,
            OLD_CREDENTIAL.nonce,
            OLD_CREDENTIAL.authTag
        ]
    );
});


// 5. Desabilitação sem apagar senha

test('Desabilita monitoramento sem remover a credencial', async t => {
    const h = createHarness(t, {
        existing: true
    });

    const result = await saveSettings(
        '42',
        settings({ enabled: false }),
        h.dependencies
    );

    assert.equal(result.enabled, false);
    assert.equal(result.has_password, true);

    assert.deepEqual(
        h.getWrite().params.slice(4),
        [
            OLD_CREDENTIAL.ciphertext,
            OLD_CREDENTIAL.nonce,
            OLD_CREDENTIAL.authTag
        ]
    );

    assert.deepEqual(h.encryptedPasswords, []);
});


// 6. Rotação da senha

test('Substitui integralmente a credencial quando recebe nova senha', async t => {
    const h = createHarness(t, {
        existing: true
    });

    await saveSettings(
        '42',
        settings({
            password: 'new-test-password'
        }),
        h.dependencies
    );

    assert.deepEqual(
        h.encryptedPasswords,
        ['new-test-password']
    );

    assert.deepEqual(
        h.getWrite().params.slice(4),
        [
            NEW_CREDENTIAL.ciphertext,
            NEW_CREDENTIAL.nonce,
            NEW_CREDENTIAL.authTag
        ]
    );
});


// 7. Habilitação sem credencial

test('Rejeita habilitação quando não existe senha', async t => {
    const h = createHarness(t);

    await assert.rejects(
        saveSettings(
            '42',
            settings(),
            h.dependencies
        ),
        /Informe a senha de monitoramento/
    );

    assert.equal(h.getWrite(), undefined);
    assert.equal(h.queries.at(-1).sql, 'ROLLBACK');
    assert.equal(h.isReleased(), true);
});


// 8. Configurações inválidas

test('Rejeita configurações e senhas inválidas antes de acessar banco', async t => {
    const h = createHarness(t);

    for (const data of [
        null,
        undefined,
        [],
        'invalid',
        settings({ password: '' }),
        settings({ password: null }),
        settings({ password: false }),
        settings({ restPort: 65536 }),
        settings({ enabled: 'true' })
    ]) {
        await assert.rejects(
            saveSettings(
                '42',
                data,
                h.dependencies
            )
        );
    }

    assert.deepEqual(h.queries, []);
    assert.deepEqual(h.encryptedPasswords, []);
});


// 9. Equipamento fora da rede autorizada

test('Rejeita endereço fora da rede de monitoramento', async t => {
    const h = createHarness(t, {
        host: '192.168.1.1',
        existing: true
    });

    await assert.rejects(
        saveSettings(
            '42',
            settings(),
            h.dependencies
        ),
        /fora da rede de monitoramento/
    );

    assert.equal(h.getWrite(), undefined);
    assert.equal(h.queries.at(-1).sql, 'ROLLBACK');
    assert.equal(h.isReleased(), true);
});


// 10. Falha durante a persistência

test('Executa rollback quando falha a gravação das configurações', async t => {
    const h = createHarness(t, {
        existing: true,
        writeError: true
    });

    await assert.rejects(
        saveSettings(
            '42',
            settings(),
            h.dependencies
        ),
        /Falha simulada na gravação/
    );

    assert.equal(h.queries.at(-1).sql, 'ROLLBACK');
    assert.equal(h.isReleased(), true);

    assert.equal(
        h.queries.some(
            query => query.sql === 'COMMIT'
        ),
        false
    );
});

test('Managed monitoring credentials respect the selected deployment profile', async () => {
    const { getMonitoringCredentials } = require('../../../src/modules/monitoring/configuration/monitoringRepository');
    for (const [profile, host, reservation, allowed] of [
        ['primary', '10.11.0.4', '1', true],
        ['primary', '10.10.0.4', '1', false],
        ['lab', '10.10.0.4', '1', true],
        ['lab', '10.11.0.4', '1', false],
        ['primary', '10.11.0.3', '1', false],
        ['primary', '10.11.0.4', null, false],
        ['primary', '10.10.0.2', null, true]
    ]) {
        let decrypted = false;
        const dependencies = {
            profile,
            database: { async query() { return { rows: [{
                host, provisioning_reservation_id: reservation, rest_port: 8443,
                username: 'mkm-monitor'
            }] }; } },
            decrypt() { decrypted = true; return 'synthetic-password'; }
        };
        if (allowed) {
            const result = await getMonitoringCredentials('42', dependencies);
            assert.equal(result.host, host);
            assert.equal(result.transport, reservation ? 'isolated' : undefined);
        } else {
            await assert.rejects(getMonitoringCredentials('42', dependencies), /Endereço de monitoramento inválido/);
        }
        assert.equal(decrypted, allowed);
    }
});
