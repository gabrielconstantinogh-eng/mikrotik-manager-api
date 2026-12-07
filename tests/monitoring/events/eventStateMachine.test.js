const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
    createInitialState,
    processObservation
} = require(
    '../../../src/modules/monitoring/events/eventStateMachine'
);

const BASE_TIME = Date.parse(
    '2026-12-06T01:00:00.000Z'
);

function timestamp(seconds) {
    return new Date(
        BASE_TIME + seconds * 1000
    ).toISOString();
}

function observe(state, status, seconds) {
    return processObservation(state, {
        status,
        observedAt: timestamp(seconds)
    });
}

function createFailedState() {
    const first = observe(
        createInitialState(), 'failed', 0
    );

    return observe(
        first.state, 'failed', 30
    ).state;
}

test('Estado inicial desconhecido', () => {
    const state = createInitialState();

    assert.equal(state.confirmedState, 'unknown');
    assert.equal(state.consecutiveCount, 0);
    assert.equal(state.pendingState, null);
});

test('Uma falha não abre incidente', () => {
    const result = observe(
        createInitialState(), 'failed', 0
    );

    assert.equal(result.transition, null);
    assert.equal(result.state.consecutiveCount, 1);
});

test('Duas falhas consecutivas abrem incidente', () => {
    const first = observe(
        createInitialState(), 'failed', 0
    );

    const second = observe(
        first.state, 'failed', 30
    );

    assert.equal(second.transition.action, 'open');
    assert.equal(second.state.confirmedState, 'failed');

    assert.equal(
        second.transition.effectiveAt,
        timestamp(0)
    );

    assert.equal(
        second.transition.confirmedAt,
        timestamp(30)
    );
});

test('Falha adicional não duplica incidente', () => {
    const result = observe(
        createFailedState(), 'failed', 60
    );

    assert.equal(result.transition, null);
});

test('Uma recuperação não encerra incidente', () => {
    const result = observe(
        createFailedState(), 'healthy', 60
    );

    assert.equal(result.transition, null);
    assert.equal(result.state.confirmedState, 'failed');
});

test('Duas recuperações encerram incidente', () => {
    const first = observe(
        createFailedState(), 'healthy', 60
    );

    const second = observe(
        first.state, 'healthy', 90
    );

    assert.equal(
        second.transition.action,
        'resolve'
    );

    assert.equal(
        second.transition.effectiveAt,
        timestamp(60)
    );

    assert.equal(
        second.state.confirmedState,
        'healthy'
    );
});

test('Sucesso inicial não gera incidente', () => {
    const first = observe(
        createInitialState(), 'healthy', 0
    );

    const second = observe(
        first.state, 'healthy', 30
    );

    assert.equal(second.transition.action, 'none');
    assert.equal(second.state.confirmedState, 'healthy');
});

test('Sucesso interrompe sequência de falhas', () => {
    const first = observe(
        createInitialState(), 'healthy', 0
    );

    const healthy = observe(
        first.state, 'healthy', 30
    );

    const failure = observe(
        healthy.state, 'failed', 60
    );

    const recovery = observe(
        failure.state, 'healthy', 90
    );

    assert.equal(recovery.transition, null);
    assert.equal(recovery.state.consecutiveCount, 0);
    assert.equal(recovery.state.confirmedState, 'healthy');
});

test('Observação desconhecida interrompe confirmação', () => {
    const first = observe(
        createInitialState(), 'failed', 0
    );

    const unknown = observe(
        first.state, 'unknown', 30
    );

    const second = observe(
        unknown.state, 'failed', 60
    );

    assert.equal(second.transition, null);
    assert.equal(second.state.consecutiveCount, 1);
});

test('Observação desconhecida não encerra incidente', () => {
    const result = observe(
        createFailedState(), 'unknown', 60
    );

    assert.equal(result.transition, null);
    assert.equal(result.state.confirmedState, 'failed');
});

test('Falha interrompe sequência de recuperação', () => {
    const first = observe(
        createFailedState(), 'healthy', 60
    );

    const failure = observe(
        first.state, 'failed', 90
    );

    assert.equal(failure.transition, null);
    assert.equal(failure.state.consecutiveCount, 0);
    assert.equal(failure.state.confirmedState, 'failed');
});

test('Ignora observação duplicada', () => {
    const first = observe(
        createInitialState(), 'failed', 30
    );

    const duplicate = observe(
        first.state, 'failed', 30
    );

    assert.equal(duplicate.ignored, true);
    assert.equal(duplicate.state.consecutiveCount, 1);
});

test('Ignora observação atrasada', () => {
    const first = observe(
        createInitialState(), 'failed', 30
    );

    const older = observe(
        first.state, 'healthy', 0
    );

    assert.equal(older.ignored, true);
    assert.equal(older.state.pendingState, 'failed');
});

test('Lacuna interrompe sequência de falhas', () => {
    const first = observe(
        createInitialState(), 'failed', 0
    );

    const second = observe(
        first.state, 'failed', 180
    );

    assert.equal(second.transition, null);
    assert.equal(second.state.consecutiveCount, 1);

    assert.equal(
        second.state.pendingSince,
        timestamp(180)
    );
});

test('Estado serializado preserva incidente após reinício', () => {
    const persisted = JSON.parse(
        JSON.stringify(createFailedState())
    );

    const result = observe(
        persisted, 'failed', 60
    );

    assert.equal(result.transition, null);
    assert.equal(result.state.confirmedState, 'failed');
});

test('Rejeita observação inválida', () => {
    assert.throws(() => {
        observe(createInitialState(), 'invalid', 0);
    });
});

test('Rejeita timestamp inválido', () => {
    assert.throws(() => {
        processObservation(createInitialState(), {
            status: 'healthy',
            observedAt: 'invalid'
        });
    });
});

test('Rejeita limite de confirmação inválido', () => {
    assert.throws(() => {
        processObservation(
            createInitialState(),
            {
                status: 'failed',
                observedAt: timestamp(0)
            },
            {
                failureThreshold: 0
            }
        );
    });
});
