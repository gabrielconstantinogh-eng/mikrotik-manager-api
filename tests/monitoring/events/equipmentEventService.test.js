
const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
    getEventObservation,
    processEquipmentObservation
} = require(
    '../../../src/modules/monitoring/events/equipmentEventService'
);

test('Equipamento online indica recuperação', () => {
    for (const failure of [
        'offline',
        'auth_error',
        'tls_error',
        'api_error'
    ]) {
        assert.equal(
            getEventObservation('online', failure),
            'healthy'
        );
    }
});

test('Equipamento inacessível confirma observação de falha', () => {
    assert.equal(
        getEventObservation('offline', 'offline'),
        'failed'
    );
});

test('Erro de autenticação não indica equipamento inacessível', () => {
    assert.equal(
        getEventObservation('auth_error', 'offline'),
        'unknown'
    );
});

test('Erro TLS não indica equipamento inacessível', () => {
    assert.equal(
        getEventObservation('tls_error', 'offline'),
        'unknown'
    );
});

test('Erro REST não indica equipamento inacessível', () => {
    assert.equal(
        getEventObservation('api_error', 'offline'),
        'unknown'
    );
});

test('Equipamento inacessível não confirma erro TLS', () => {
    assert.equal(
        getEventObservation('offline', 'tls_error'),
        'unknown'
    );
});

test('Status desconhecido não confirma falhas', () => {
    for (const failure of [
        'offline',
        'auth_error',
        'tls_error',
        'api_error'
    ]) {
        assert.equal(
            getEventObservation('unknown', failure),
            'unknown'
        );
    }
});

test('Cada erro confirma apenas sua própria categoria', () => {
    for (const failure of [
        'offline',
        'auth_error',
        'tls_error',
        'api_error'
    ]) {
        assert.equal(
            getEventObservation(failure, failure),
            'failed'
        );
    }
});

test('Rejeita ID inválido antes de acessar o banco', async () => {
    const database = {
        async connect() {
            assert.fail('Não deveria acessar o banco.');
        }
    };

    await assert.rejects(
        processEquipmentObservation({
            equipmentId: 'invalid',
            status: 'online'
        }, database),
        /ID do equipamento inválido/
    );
});

test('Rejeita status inválido antes de acessar o banco', async () => {
    const database = {
        async connect() {
            assert.fail('Não deveria acessar o banco.');
        }
    };

    await assert.rejects(
        processEquipmentObservation({
            equipmentId: '1',
            status: 'invalid'
        }, database),
        /Status do equipamento inválido/
    );
});

test('Ignora equipamento com monitoramento desabilitado', async () => {
    const calls = [];
    let released = false;

    const database = {
        async connect() {
            return {
                async query(sql) {
                    const normalized = sql.trim();

                    calls.push(normalized);

                    if (
                        normalized.startsWith('SELECT')
                    ) {
                        return {
                            rowCount: 0,
                            rows: []
                        };
                    }

                    return { rows: [] };
                },

                release() {
                    released = true;
                }
            };
        }
    };

    const result =
        await processEquipmentObservation({
            equipmentId: '1',
            status: 'offline'
        }, database);

    assert.equal(result.skipped, true);
    assert.equal(result.opened.length, 0);
    assert.equal(result.resolved.length, 0);

    assert.equal(calls.length, 3);
    assert.equal(calls[0], 'BEGIN');
    assert.equal(calls[2], 'COMMIT');
    assert.equal(released, true);
});

test('Executa rollback quando ocorre falha no banco', async () => {
    const calls = [];
    let released = false;

    const database = {
        async connect() {
            return {
                async query(sql) {
                    const normalized = sql.trim();

                    calls.push(normalized);

                    if (
                        normalized.startsWith('SELECT')
                    ) {
                        throw new Error(
                            'Falha simulada no banco.'
                        );
                    }

                    return { rows: [] };
                },

                release() {
                    released = true;
                }
            };
        }
    };

    await assert.rejects(
        processEquipmentObservation({
            equipmentId: '1',
            status: 'offline'
        }, database),
        /Falha simulada no banco/
    );

    assert.equal(calls[0], 'BEGIN');
    assert.equal(calls[2], 'ROLLBACK');
    assert.equal(released, true);
});
