const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { isIP } = require('node:net');
const { validatePublicKey } = require('../provisioning/provisioningValidation');
const execute = promisify(execFile);
const { deploymentProfile, profileAddress } = require('../../config/deploymentProfile');

class AgentError extends Error {
    constructor(code) { super(code); this.code = code; }
}
function address(value, profile = 'lab') {
    try { return profileAddress(profile, value); }
    catch { throw new AgentError('INVALID_ADDRESS'); }
}
function key(value) {
    try { return validatePublicKey(value); }
    catch { throw new AgentError('INVALID_PUBLIC_KEY'); }
}
function interfaceName(value) {
    // Never operate the existing legacy hub in this first version.
    if (typeof value !== 'string' || !/^mkm-[a-zA-Z0-9][a-zA-Z0-9_.-]{0,10}$/.test(value)) {
        throw new AgentError('INVALID_INTERFACE');
    }
    return value;
}
function ipv4Number(value) {
    return value.split('.').reduce((n, part) => n * 256 + Number(part), 0);
}
function parseCidr(value) {
    const [host, mask, extra] = value.split('/');
    const family = isIP(host);
    if (extra !== undefined || !family || !/^\d{1,3}$/.test(mask || '') ||
        Number(mask) > (family === 4 ? 32 : 128)) throw new AgentError('INVALID_ALLOWED_IPS');
    return { host, family, prefix: Number(mask) };
}
function overlaps(value, host) {
    const cidr = parseCidr(value);
    if (cidr.family !== 4) return false;
    const block = 2 ** (32 - cidr.prefix);
    return Math.floor(ipv4Number(cidr.host) / block) === Math.floor(ipv4Number(host) / block);
}
function parsePeers(output) {
    const peers = new Map();
    for (const row of output.trim().split(/\r?\n/).filter(Boolean)) {
        const [publicKey, ...fields] = row.trim().split(/\s+/);
        key(publicKey);
        if (peers.has(publicKey) || !fields.length) throw new AgentError('INVALID_PEER_LIST');
        const ips = fields.join(' ').split(/[,\s]+/).filter(Boolean);
        const allowed = ips.length === 1 && ips[0] === '(none)' ? [] : ips;
        for (const ip of allowed) parseCidr(ip);
        peers.set(publicKey, allowed);
    }
    return peers;
}
async function runWg(args) {
    try {
        const result = await execute('/usr/bin/wg', args, {
            timeout: 5000, maxBuffer: 1024 * 1024,
            env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }
        });
        return result.stdout;
    } catch {
        // Do not propagate command output, argv or key material into logs.
        throw new AgentError('WG_COMMAND_FAILED');
    }
}
function createWireguardAdapter({ name, hubPublicKey, run = runWg, profile }) {
    const iface = interfaceName(name);
    const expected = key(hubPublicKey);
    const selected = deploymentProfile(profile ?? 'lab');
    if (profile !== undefined && iface !== selected.hub) throw new AgentError('INVALID_INTERFACE');
    const validateAddress = host => address(host, selected.name);
    async function inspect() {
        const actual = (await run(['show', iface, 'public-key'])).trim();
        if (actual !== expected) throw new AgentError('HUB_IDENTITY_MISMATCH');
        return parsePeers(await run(['show', iface, 'allowed-ips']));
    }
    async function add(peer, host, check = () => {}) {
        key(peer); validateAddress(host);
        if (peer === expected) throw new AgentError('HUB_KEY_CONFLICT');
        const current = await inspect();
        if (current.has(peer) || [...current.values()].some(ips => ips.some(ip => overlaps(ip, host)))) {
            throw new AgentError('PEER_CONFLICT');
        }
        check();
        await run(['set', iface, 'peer', peer, 'allowed-ips', host + '/32']);
    }
    async function remove(peer, host, check = () => {}) {
        key(peer); validateAddress(host);
        if (peer === expected) throw new AgentError('HUB_KEY_CONFLICT');
        const current = await inspect();
        if (!current.has(peer)) return;
        const ips = current.get(peer);
        if (ips.length !== 1 || ips[0] !== host + '/32') throw new AgentError('PEER_CONFLICT');
        check();
        await run(['set', iface, 'peer', peer, 'remove']);
    }
    return { inspect, add, remove, hubPublicKey: expected, validateAddress };
}
module.exports = { AgentError, address, key, interfaceName, overlaps, parsePeers, createWireguardAdapter };
