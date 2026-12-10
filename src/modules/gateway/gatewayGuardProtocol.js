'use strict';

const net = require('node:net');
const { lstatSync } = require('node:fs');
const { address, key } = require('../wireguard/wireguardAdapter');

const SOCKET = '/run/mkm-gateway-guard.sock';
const MAX_FRAME = 128;
const {deploymentProfile}=require('../../config/deploymentProfile');

function encodeRequest(target, profile='lab') {
    return 'MKM-GUARD1 ' + address(target?.host,profile) + ' ' + key(target?.wgPublicKey) + '\n';
}

function parseRequest(frame, profile='lab') {
    if (!Buffer.isBuffer(frame) || frame.length > MAX_FRAME || frame.some(b => b > 127)) {
        throw Error('GUARD_FRAME');
    }
    const m = /^MKM-GUARD1 ([0-9.]{7,15}) ([A-Za-z0-9+/]{43}=)\n$/.exec(frame.toString('ascii'));
    if (!m || m[0].length !== frame.length) throw Error('GUARD_FRAME');
    return { host: address(m[1],profile), wgPublicKey: key(m[2]) };
}

// One request per connection. Bound memory and duration, including clients
// that never send a newline. Never echo input or diagnostics.
function readFrame(stream, { max = MAX_FRAME, timeoutMs = 1000 } = {}) {
    return new Promise((resolve, reject) => {
        let chunks = [], size = 0, done = false;
        const timer = setTimeout(() => finish(Error('GUARD_TIMEOUT')), timeoutMs);
        function finish(err, value) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            stream.removeListener('data', data);
            stream.removeListener('end', ended);
            stream.removeListener('close', ended);
            stream.removeListener('error', ended);
            chunks = [];
            if (err) reject(err); else resolve(value);
        }
        function ended() { finish(Error('GUARD_IO')); }
        function data(chunk) {
            size += chunk.length;
            if (size > max) return finish(Error('GUARD_FRAME'));
            chunks.push(chunk);
            const i = chunk.indexOf(10);
            if (i === -1) return;
            if (i !== chunk.length - 1) return finish(Error('GUARD_FRAME'));
            finish(null, Buffer.concat(chunks, size));
        }
        stream.on('data', data);
        stream.once('end', ended);
        stream.once('close', ended);
        stream.once('error', ended);
    });
}

function assertSocket(path = SOCKET, { stat = lstatSync, gid = process.getgid() } = {}) {
    const s = stat(path);
    if (!s.isSocket() || s.uid !== 0 || s.gid !== gid || (s.mode & 0o777) !== 0o660) {
        throw Error('GUARD_SOCKET');
    }
}

// Only the trusted transport group can connect to the root-owned socket.
// The kernel guard returns a single boolean; it never sends peer lists.
function createGuardClient({ profile='lab', socketPath = deploymentProfile(profile).guardSocket, timeoutMs = 2200,
    checkSocket = assertSocket, connect = net.createConnection } = {}) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000) throw Error('GUARD_TIMEOUT');
    return {
        async verifyPeer(target) {
            let socket;
            try {
                const frame = encodeRequest(target,profile);
                checkSocket(socketPath);
                socket = connect(socketPath);
                socket.on('error', () => {});
                const answer = readFrame(socket, { max: 8, timeoutMs });
                socket.write(frame);
                return (await answer).equals(Buffer.from('OK\n'));
            } catch { return false; }
            finally { socket?.destroy(); }
        }
    };
}

async function serveGuard(input, verifyPeer, profile='lab') {
    try {
        const target = parseRequest(await readFrame(input),profile);
        input.pause();
        return await verifyPeer(target) === true ? 'OK\n' : 'DENIED\n';
    } catch { return 'DENIED\n'; }
}

module.exports = { SOCKET, MAX_FRAME, encodeRequest, parseRequest, readFrame,
    assertSocket, createGuardClient, serveGuard };
