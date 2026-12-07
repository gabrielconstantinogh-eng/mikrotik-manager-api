function isFreshObservation(
    timestamp,
    nowMs,
    maxAgeMs
) {
    if (
        !(timestamp instanceof Date) &&
        typeof timestamp !== 'string'
    ) {
        return false;
    }

    if (
        !Number.isFinite(nowMs) ||
        !Number.isFinite(maxAgeMs) ||
        maxAgeMs < 0
    ) {
        return false;
    }

    const observedMs = new Date(timestamp).getTime();
    const ageMs = nowMs - observedMs;

    return Number.isFinite(ageMs) &&
        ageMs >= 0 &&
        ageMs <= maxAgeMs;
}

module.exports = {
    isFreshObservation
};
