const DEFAULT_FAILURE_THRESHOLD = 2;
const DEFAULT_RECOVERY_THRESHOLD = 2;

const VALID_OBSERVATIONS = new Set([
    'healthy',
    'failed',
    'unknown'
]);

function createInitialState() {
    return {
        confirmedState: 'unknown',
        pendingState: null,
        consecutiveCount: 0,
        pendingSince: null,
        lastObservationAt: null
    };
}

function clearPending(state) {
    state.pendingState = null;
    state.consecutiveCount = 0;
    state.pendingSince = null;
}

function normalizeTimestamp(value) {
    if (value === null || value === undefined) {
        throw new Error('Timestamp obrigatório.');
    }

    const timestamp = new Date(value);

    if (!Number.isFinite(timestamp.getTime())) {
        throw new Error('Timestamp inválido.');
    }

    return timestamp.toISOString();
}

function processObservation(
    previousState,
    observation,
    options = {}
) {
    const {
        failureThreshold = DEFAULT_FAILURE_THRESHOLD,
        recoveryThreshold = DEFAULT_RECOVERY_THRESHOLD,
        maxGapMs = 120000
    } = options;

    if (
        !Number.isInteger(failureThreshold) ||
        failureThreshold < 1 ||
        !Number.isInteger(recoveryThreshold) ||
        recoveryThreshold < 1 ||
        !Number.isFinite(maxGapMs) ||
        maxGapMs <= 0
    ) {
        throw new Error(
            'Configuração da máquina de estados inválida.'
        );
    }

    if (!VALID_OBSERVATIONS.has(observation.status)) {
        throw new Error('Observação inválida.');
    }

    const observedAt = normalizeTimestamp(
        observation.observedAt
    );

    const state = {
        ...createInitialState(),
        ...previousState
    };

    const observedTime =
        new Date(observedAt).getTime();

    if (state.lastObservationAt !== null) {
        const previousTime = new Date(
            state.lastObservationAt
        ).getTime();

        // Ignora observações duplicadas ou atrasadas.
        if (observedTime <= previousTime) {
            return {
                state,
                transition: null,
                ignored: true
            };
        }

        // Uma lacuna interrompe a sequência
        // de observações consecutivas.
        if (
            observedTime - previousTime > maxGapMs
        ) {
            clearPending(state);
        }
    }

    state.lastObservationAt = observedAt;

    // Ausência de dados não confirma falha
    // nem recuperação.
    if (observation.status === 'unknown') {
        clearPending(state);

        return {
            state,
            transition: null,
            ignored: false
        };
    }

    // O equipamento permanece no estado
    // anteriormente confirmado.
    if (
        observation.status === state.confirmedState
    ) {
        clearPending(state);

        return {
            state,
            transition: null,
            ignored: false
        };
    }

    // Inicia ou incrementa uma transição.
    if (
        state.pendingState !== observation.status
    ) {
        state.pendingState = observation.status;
        state.consecutiveCount = 1;
        state.pendingSince = observedAt;
    } else {
        state.consecutiveCount++;
    }

    const threshold =
        observation.status === 'failed'
            ? failureThreshold
            : recoveryThreshold;

    if (state.consecutiveCount < threshold) {
        return {
            state,
            transition: null,
            ignored: false
        };
    }

    const previousConfirmedState =
        state.confirmedState;

    const effectiveAt = state.pendingSince;

    state.confirmedState = observation.status;

    clearPending(state);

    let action = 'none';

    if (state.confirmedState === 'failed') {
        action = 'open';
    } else if (
        previousConfirmedState === 'failed' &&
        state.confirmedState === 'healthy'
    ) {
        action = 'resolve';
    }

    return {
        state,

        transition: {
            action,
            from: previousConfirmedState,
            to: state.confirmedState,
            effectiveAt,
            confirmedAt: observedAt
        },

        ignored: false
    };
}

module.exports = {
    createInitialState,
    processObservation
};
