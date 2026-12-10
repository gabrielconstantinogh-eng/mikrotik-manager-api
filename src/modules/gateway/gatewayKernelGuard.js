'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { statSync } = require('node:fs');
const { address, key, overlaps, parsePeers } = require('../wireguard/wireguardAdapter');
const exec = promisify(execFile);
const {deploymentProfile}=require('../../config/deploymentProfile');
const HUB = 'mkm-hub';
const SOURCE = '10.10.0.1';
const NAMESPACE_HANDLE = '/run/mkm-gateway-netns';

function assertExclusivePeer(raw, peer, host, profile='lab') {
    key(peer);
    address(host,profile);
    if (typeof raw !== 'string' || raw.length > 1048576) throw Error('INVALID_PEERS');
    const peers = parsePeers(raw);
    const ips = peers.get(peer);
    if (!ips || ips.length !== 1 || ips[0] !== host + '/32') throw Error('PEER_MISMATCH');
    for (const [other, allowed] of peers) {
        if (other !== peer && allowed.some(ip => overlaps(ip, host))) throw Error('PEER_OVERLAP');
    }
}

function assertRoute(raw, host, profile='lab') {
    address(host);
    const routes = JSON.parse(raw);
    if (!Array.isArray(routes) || routes.length !== 1) throw Error('INVALID_ROUTE');
    const r = routes[0];
    if (r.dst !== host || r.dev !== deploymentProfile(profile).hub || r.prefsrc !== deploymentProfile(profile).source
        || (r.type !== undefined && r.type !== 'unicast')
        || (r.table !== undefined && !['main', 254].includes(r.table))
        || ['gateway','via','multipath','nhid','encap','nexthops'].some(k => Object.hasOwn(r,k))) {
        throw Error('UNEXPECTED_ROUTE');
    }
}

function assertNamespace(expected = NAMESPACE_HANDLE, stat = statSync) {
    const actual = stat('/proc/self/ns/net');
    const wanted = stat(expected);
    if (actual.dev !== wanted.dev || actual.ino !== wanted.ino) throw Error('NAMESPACE_MISMATCH');
}

async function runReadOnly(file, args) {
    try {
        return (await exec(file, args, {
            timeout: 900, maxBuffer: 1048576,
            env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL: 'C' }
        })).stdout;
    } catch { throw Error('KERNEL_INSPECTION_FAILED'); }
}

// This module only inspects. Do not expose it as a generic command service.
// No wg dump (which includes private keys), set, nft changes or shell.
function createKernelGuard({
    hubPublicKey, profile='lab', namespaceHandle = deploymentProfile(profile).namespaceHandle, stat = statSync,
    run = runReadOnly
} = {}) {
    const expected = key(hubPublicKey);
    const hub=deploymentProfile(profile).hub;
    const wg = (...args) => run('/usr/bin/wg', args);
    const ip = (...args) => run('/usr/sbin/ip', args);
    async function inspect(target) {
        const host = address(target?.host,profile);
        const peer = key(target?.wgPublicKey);
        if (peer === expected) throw Error('HUB_KEY_CONFLICT');
        assertNamespace(namespaceHandle, stat);
        if ((await wg('show','interfaces')).trim() !== hub) throw Error('UNEXPECTED_INTERFACES');
        if ((await wg('show',hub,'public-key')).trim() !== expected) throw Error('HUB_MISMATCH');
        assertExclusivePeer(await wg('show',hub,'allowed-ips'), peer, host, profile);
        assertRoute(await ip('-j','-4','route','get',host), host, profile);
        if ((await wg('show',hub,'public-key')).trim() !== expected) throw Error('HUB_MISMATCH');
        assertNamespace(namespaceHandle, stat);
        return true;
    }
    return {
        async verifyPeer(target) {
            try { return await inspect(target); }
            catch { return false; }
        }
    };
}

module.exports = { assertExclusivePeer, assertRoute, assertNamespace, createKernelGuard };
