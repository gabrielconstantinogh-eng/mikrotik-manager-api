'use strict';

const net = require('node:net');
const { MAX_HANDSHAKE_BYTES, parseHandshake } = require('./gatewayTransportProtocol');
const { validateTarget } = require('./gatewayTransportRepository');
const { MAX_SESSION_SECONDS, IDLE_TIMEOUT_SECONDS } = require('./gatewayContract');

// Core only: no default dialer, no default authorization or peer verifier.
// Production wiring must bind this to a private Unix socket, with verified
// frontend identity, the dedicated database role and an isolated kernel guard.
function createGatewayBroker({
    repository, verifyPeer, dial, onReceiptError = () => {},
    maxSessions = 16, handshakeMs = 5000, recheckMs = 2000,
    checkTimeoutMs = 2500, idleMs = IDLE_TIMEOUT_SECONDS * 1000,
    lifetimeMs = MAX_SESSION_SECONDS * 1000
} = {}) {
    for (const fn of [repository?.claim, repository?.live, repository?.end, verifyPeer, dial, onReceiptError]) {
        if (typeof fn !== 'function') throw new TypeError('Gateway dependencies required');
    }
    for (const [value, limit] of [[maxSessions, 64], [handshakeMs, 10000],
        [recheckMs, 5000], [checkTimeoutMs, 5000],
        [idleMs, IDLE_TIMEOUT_SECONDS * 1000], [lifetimeMs, MAX_SESSION_SECONDS * 1000]]) {
        if (!Number.isSafeInteger(value) || value < 1 || value > limit) throw new TypeError('Invalid gateway limit');
    }

    const active = new Set();
    let stopping = false;
    const server = net.createServer(client => {
        client.on('error', () => {});
        if (stopping || active.size >= maxSessions) { client.destroy(); return; }
        let upstream, target, reason, phase = 'handshake', pendingClaim = false;
        let receiptStarted = false, buffer = Buffer.alloc(0);
        let handshakeTimer, deadlineTimer, idleTimer, checkTimer, checkWatchdog;
        const entry = { finish };
        active.add(entry);

        function reportReceiptError() {
            try { onReceiptError(); } catch {}
        }
        function release() {
            if (!reason || pendingClaim || receiptStarted) return;
            if (!target) { active.delete(entry); return; }
            receiptStarted = true;
            // Retain the slot until the receipt settles. No new socket is
            // permitted to exploit a stuck database by freeing slots early.
            Promise.resolve().then(() => repository.end(target.id, reason))
                .catch(reportReceiptError).finally(() => active.delete(entry));
        }
        function finish(why = 'closed') {
            if (reason) return;
            reason = why;
            phase = 'closed';
            clearTimeout(handshakeTimer);
            clearTimeout(deadlineTimer);
            clearTimeout(idleTimer);
            clearTimeout(checkTimer);
            clearTimeout(checkWatchdog);
            client.destroy();
            upstream?.destroy();
            release();
        }
        handshakeTimer = setTimeout(() => finish('transport_error'), handshakeMs);
        client.once('close', () => finish());
        client.once('end', () => finish());
        client.on('error', () => finish('transport_error'));
        client.on('data', receive);

        async function allowed() {
            // Both checks are mandatory and must return literal true.
            if (await repository.live(target.id) !== true || reason) return false;
            return await verifyPeer(target) === true && !reason;
        }

        function touch() {
            if (reason || phase !== 'stream') return;
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => finish('idle'), idleMs);
        }

        function scheduleCheck() {
            if (reason) return;
            checkTimer = setTimeout(async () => {
                checkWatchdog = setTimeout(() => finish('transport_error'), checkTimeoutMs);
                try {
                    if (!await allowed()) return finish('revoked');
                    if (!reason) scheduleCheck();
                } catch { finish('transport_error'); }
                finally { clearTimeout(checkWatchdog); }
            }, recheckMs);
        }

        async function connected() {
            if (reason || phase !== 'connecting') return;
            phase = 'checking';
            try {
                if (!await allowed()) return finish('revoked');
                if (reason) return;
                clearTimeout(handshakeTimer);
                phase = 'stream';
                client.removeListener('data', receive);
                client.on('data', touch);
                upstream.on('data', touch);
                // Write the acknowledgement before any upstream bytes.
                client.write('OK\n');
                client.pipe(upstream);
                upstream.pipe(client);
                touch();
                scheduleCheck();
                upstream.resume();
                client.resume();
            } catch { finish('transport_error'); }
        }

        async function receive(chunk) {
            if (reason || phase !== 'handshake') return finish('transport_error');
            if (buffer.length + chunk.length > MAX_HANDSHAKE_BYTES) return finish('transport_error');
            buffer = Buffer.concat([buffer, chunk]);
            if (!buffer.includes(10)) return;
            let request;
            try { request = parseHandshake(buffer); }
            catch { return finish('transport_error'); }
            buffer.fill(0);
            buffer = Buffer.alloc(0);
            phase = 'claiming';
            // Keep reading while authorization is pending so FIN and any
            // premature application bytes are observed immediately.
            // receive() rejects all data until the acknowledgement.
            pendingClaim = true;
            try {
                const result = await repository.claim(request);
                if (result !== null) target = validateTarget(result);
            } catch {
                finish('transport_error');
            } finally {
                request = null;
                pendingClaim = false;
                release();
            }
            if (reason) return;
            if (!target) return finish('revoked');
            const remaining = Math.min(Date.parse(target.deadlineAt) - Date.now(), lifetimeMs);
            if (remaining <= 0) return finish('expired');
            deadlineTimer = setTimeout(() => finish('expired'), remaining);
            try {
                if (!await allowed()) return finish('revoked');
                if (reason) return;
                phase = 'connecting';
                upstream = dial(target);
                if (!(upstream instanceof net.Socket)) throw new Error('Invalid gateway dialer');
                upstream.pause();
                upstream.on('error', () => finish('transport_error'));
                upstream.once('close', () => finish(phase === 'stream' ? 'closed' : 'transport_error'));
                upstream.once('end', () => finish());
                upstream.once('connect', connected);
                if (!upstream.connecting && upstream.remoteAddress) void connected();
            } catch { finish('transport_error'); }
        }
    });
    server.maxConnections = maxSessions + 1;
    return {
        server,
        close() {
            stopping = true;
            for (const entry of active) entry.finish('shutdown');
            if (!server.listening) return Promise.resolve();
            return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
    };
}

module.exports = { createGatewayBroker };
