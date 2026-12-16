// Experimental pure state machine. Persist state atomically before consuming events.
const { isFreshObservation } = require('../utils/observationFreshness');
const { classifyWanSnapshot } = require('./wanSnapshotClassifier');

function advanceWanTransition(previous, snapshot, options = {}) {
    const { nowMs, maxAgeMs = 60000, maxGapMs = 120000, threshold = 2 } = options;
    if (!Number.isInteger(threshold) || threshold < 2 ||
        !Number.isFinite(maxGapMs) || maxGapMs <= 0) throw new Error('Invalid transition policy');
    const state = { confirmed: null, pending: null, count: 0, lastAt: null, ...previous };
    const result = (event = null, ignored = false) => ({ state, event, ignored });
    const clear = () => { state.pending = null; state.count = 0; };
    if (!isFreshObservation(snapshot?.observedAt, nowMs, maxAgeMs)) {
        clear(); return result();
    }
    const at = new Date(snapshot.observedAt).getTime();
    if (state.lastAt !== null && at <= state.lastAt) return result(null, true);
    if (state.lastAt !== null && at - state.lastAt > maxGapMs) {
        clear();
        // A gap prevents us from claiming that a transition was observed.
        state.confirmed = null;
    }
    state.lastAt = at;
    const classification = classifyWanSnapshot(snapshot, { nowMs, maxAgeMs });
    const next = classification.state;
    if (next === 'unknown') { clear(); return result(); }
    const identity = snapshot.links.map(l => l.classification + ':' + l.interfaceId).sort().join('|');
    if (state.identity !== identity) {
        state.identity = identity; state.confirmed = null; clear();
    }
    if (state.confirmed === next) { clear(); return result(); }
    if (state.pending !== next) { state.pending = next; state.count = 1; }
    else state.count++;
    if (state.count < threshold) return result();
    const from = state.confirmed;
    state.confirmed = next;
    clear();
    // Startup is a baseline, not proof of a failover or recovery.
    if (from === null) return result();
    const type = from === 'primary_active' && next === 'secondary_active' ? 'failover' :
        from === 'secondary_active' && next === 'primary_active' ? 'failback' :
        next === 'all_links_unavailable' ? 'all_links_unavailable' :
        from === 'all_links_unavailable' ? 'connectivity_restored' : null;
    return result(type ? { type, from, to: next, activeInterfaceId: classification.activeInterfaceId,
        confirmedAt: new Date(at).toISOString() } : null);
}

module.exports = { advanceWanTransition };
