const https = require('node:https');
const fs = require('node:fs');
const net = require('node:net');
const tls = require('node:tls');
const path = require('node:path');
const { normalizeFingerprints, verifyManagedCertificate } = require('./certificatePolicy');
const { connectMonitorTunnel, destination, REST_PORT } = require('./monitorTunnel');

const {deploymentProfile,profileAddress}=require('../../config/deploymentProfile');

const CA_PATH =
    '/etc/mikrotik-manager/trust/routeros-ca.crt.pem';

const MANAGED_CA_PATH = '/etc/mikrotik-manager/trust/mkm-provisioning-ca.crt.pem';

function loadManagedCA(profile) {
    // Only deployment configuration, never HTTP input or equipment data.
    const file = process.env.MKM_MANAGED_CA_PATH ?? (profile==='primary'?deploymentProfile(profile).caCertPath:MANAGED_CA_PATH);
    if(profile==='primary'&&file!==deploymentProfile(profile).caCertPath)throw new RouterOSRestError('CA de outro ambiente.', 'MANAGED_CA_CONFIG');
    if (!path.isAbsolute(file) || path.normalize(file) !== file ||
        !/^\/[A-Za-z0-9_./-]+$/.test(file) || file === '/') {
        throw new RouterOSRestError('Caminho da CA gerenciada inválido.', 'MANAGED_CA_CONFIG');
    }
    try {
        return fs.readFileSync(file);
    } catch {
        throw new RouterOSRestError('CA gerenciada indisponível.', 'MANAGED_CA_UNAVAILABLE');
    }
}

const DEFAULT_PORT = 8443;
const REQUEST_TIMEOUT = 10000;
const MAX_RESPONSE_SIZE = 5 * 1024 * 1024;

const ALLOWED_ENDPOINTS = new Set([
    '/system/resource',
    '/system/identity',
    '/interface',
    '/ip/address',
    '/ip/route',
    '/routing/table',
    '/routing/rule',
    '/ip/firewall/mangle',
    '/interface/wireguard',
    '/interface/wireguard/peers',
    '/ping'
]);

const WIREGUARD_PROPERTIES = Object.freeze({
    '/interface/wireguard': Object.freeze([
        '.id',
        'name',
        'comment',
        'disabled',
        'running',
        'mtu',
        'listen-port',
        'public-key'
    ]),

    '/interface/wireguard/peers': Object.freeze([
        '.id',
        'interface',
        'public-key',
        'name',
        'comment',
        'disabled',
        'allowed-address',
        'endpoint-address',
        'endpoint-port',
        'current-endpoint-address',
        'current-endpoint-port',
        'persistent-keepalive',
        'last-handshake',
        'rx',
        'tx'
    ])
});

// Discovery only. Projected policy data does not establish probe isolation.
const ROUTING_PROPERTIES = Object.freeze({
    '/routing/table': Object.freeze(['.id', 'name', 'fib', 'disabled', 'invalid', 'dynamic']),
    '/routing/rule': Object.freeze(['.id', 'src-address', 'dst-address', 'interface',
        'routing-mark', 'min-prefix', 'action', 'table', 'disabled', 'inactive', 'dynamic']),
    '/ip/firewall/mangle': Object.freeze(['.id', 'chain', 'action', 'disabled', 'invalid', 'dynamic'])
});

class RouterOSRestError extends Error {
    constructor(message, code, statusCode = null) {
        super(message);

        this.name = 'RouterOSRestError';
        this.code = code;
        this.statusCode = statusCode;
    }
}

class RouterOSRestClient {
    constructor({
        host,
        port = DEFAULT_PORT,
        username,
        password,
        transport = 'legacy',
        equipmentId,
        getCertificateFingerprints,
        activation = false,
        profile = process.env.MKM_DEPLOYMENT_PROFILE ?? 'lab'
    }, { ca } = {}) {
        deploymentProfile(profile);
        this.profile=profile;
        if (transport==='isolated') {
            try{profileAddress(profile,host);}catch{throw new RouterOSRestError('Endereço WireGuard inválido.', 'INVALID_HOST');}
        } else if (
            !net.isIPv4(host) ||
            !host.startsWith('10.10.0.') ||
            Number(host.split('.')[3]) < 2 ||
            Number(host.split('.')[3]) > 254
        ) {
            throw new RouterOSRestError(
                'Endereço WireGuard inválido.',
                'INVALID_HOST'
            );
        }

        if (
            !Number.isInteger(port) ||
            port < 1 ||
            port > 65535
        ) {
            throw new RouterOSRestError(
                'Porta REST inválida.',
                'INVALID_PORT'
            );
        }

        if (
            typeof username !== 'string' ||
            !username.trim() ||
            username.includes(':') ||
            typeof password !== 'string' ||
            !password
        ) {
            throw new RouterOSRestError(
                'Credenciais de monitoramento inválidas.',
                'INVALID_CREDENTIALS'
            );
        }

        this.host = host;
        this.port = port;
        this.username = username;
        this.password = password;

        if (!['legacy', 'isolated'].includes(transport)) {
            throw new RouterOSRestError('Transporte inválido.', 'MONITOR_TRANSPORT_CONFIG');
        }
        this.transport = transport;
        if (activation !== false && (activation !== true || transport !== 'isolated')) throw new RouterOSRestError('Transporte inválido.', 'MONITOR_TRANSPORT_CONFIG');
        this.activation = activation;
        if (transport === 'isolated') {
            try {
                destination(equipmentId, host,profile);
                if (port !== REST_PORT) throw new Error('port');
            } catch {
                throw new RouterOSRestError('Destino isolado inválido.', 'MONITOR_TRANSPORT_CONFIG');
            }
            this.equipmentId = equipmentId;
            this.getCertificateFingerprints = getCertificateFingerprints;
        }

        this.ca = ca ?? (transport === 'isolated' ? loadManagedCA(profile) : fs.readFileSync(CA_PATH));
    }

    async request(endpoint, body = null) {
        if (!ALLOWED_ENDPOINTS.has(endpoint)) {
            return Promise.reject(
                new RouterOSRestError(
                    'Endpoint REST não permitido.',
                    'INVALID_ENDPOINT'
                )
            );
        }

        // Validate before creating the socket. Legacy requests keep the existing path.
        if ((endpoint === '/ping') !== (body !== null)) {
            throw new Error('Corpo de requisição inválido.');
        }
        let tunnel, agent;
        if (this.transport === 'isolated') {
            if (process.env.MKM_MONITOR_TRANSPORT_ENABLED !== '1') {
                throw new RouterOSRestError('Canal interno desabilitado.', 'MONITOR_TRANSPORT_CONFIG');
            }
            try {
                if (typeof this.getCertificateFingerprints !== 'function') {
                    throw new RouterOSRestError('Política de certificado ausente.', 'ERR_TLS_MKM_CERTIFICATE_POLICY');
                }
                let fingerprints;
                try { fingerprints = await this.getCertificateFingerprints(); }
                catch { throw new RouterOSRestError('Política de certificado indisponível.', 'MONITOR_TRANSPORT_POLICY_UNAVAILABLE'); }
                const allowed = normalizeFingerprints(fingerprints);
                tunnel = await connectMonitorTunnel({
                    id: this.equipmentId, host: this.host, activation: this.activation, profile:this.profile,
                    path: process.env.MKM_MONITOR_TRANSPORT_SOCKET
                });
                agent = new https.Agent({ keepAlive: false, maxCachedSessions: 0 });
                agent.createConnection = () => {
                    const secure = tls.connect({
                        socket: tunnel,
                        host: this.host,
                        ca: this.ca,
                        rejectUnauthorized: true,
                        minVersion: 'TLSv1.2',
                        // IP SAN validation must refer to the router, never the Unix socket.
                        checkServerIdentity: (_name, cert) => verifyManagedCertificate(this.host, cert, allowed)
                    });
                    tunnel.resume();
                    return secure;
                };
            } catch (error) {
                tunnel?.destroy();
                throw new RouterOSRestError('Falha no canal interno.', error.code || 'MONITOR_TRANSPORT_UNAVAILABLE');
            }
        }
        try {
            return await new Promise((resolve, reject) => {
                const authorization = Buffer.from(
                    `${this.username}:${this.password}`,
                    'utf8'
                ).toString('base64');

                const isPing = endpoint === '/ping';

                const payload = isPing
                    ? JSON.stringify(body)
                    : null;

                const properties =
                    WIREGUARD_PROPERTIES[endpoint] ?? ROUTING_PROPERTIES[endpoint];

                const requestPath = properties
                    ? `/rest${endpoint}?.proplist=${properties.join(',')}`
                    : `/rest${endpoint}`;

                const options = {
                    hostname: this.host,
                    port: this.port,
                    path: requestPath,
                    method: isPing ? 'POST' : 'GET',
                    ca: this.ca,
                    rejectUnauthorized: true,
                    minVersion: 'TLSv1.2',
                    ...(agent ? { agent } : {}),
                    headers: {
                        Authorization: `Basic ${authorization}`,
                        Accept: 'application/json',
                        ...(payload !== null ? {
                            'Content-Type': 'application/json',
                            'Content-Length': Buffer.byteLength(payload)
                        } : {})
                    }
                };

                const request = https.request(options, (response) => {
                    const chunks = [];
                    let receivedBytes = 0;

                    response.on('data', (chunk) => {
                        receivedBytes += chunk.length;

                        if (receivedBytes > MAX_RESPONSE_SIZE) {
                            request.destroy(
                                new RouterOSRestError(
                                    'Resposta REST muito grande.',
                                    'RESPONSE_TOO_LARGE'
                                )
                            );
                            return;
                        }

                        chunks.push(chunk);
                    });

                    response.on('error', reject);

                    response.on('end', () => {
                        const status = response.statusCode;

                        if (status === 401 || status === 403) {
                            return reject(
                                new RouterOSRestError(
                                    'Acesso REST não autorizado.',
                                    'AUTH_ERROR',
                                    status
                                )
                            );
                        }

                        if (status < 200 || status >= 300) {
                            return reject(
                                new RouterOSRestError(
                                    `RouterOS retornou HTTP ${status}.`,
                                    'HTTP_ERROR',
                                    status
                                )
                            );
                        }

                        try {
                            const body = Buffer.concat(chunks)
                                .toString('utf8');

                            const parsed = JSON.parse(body);

                            if (properties) {
                                const valid =
                                    Array.isArray(parsed) &&
                                    parsed.every(item =>
                                        item !== null &&
                                        typeof item === 'object' &&
                                        !Array.isArray(item) &&
                                        Object.keys(item).every(
                                            key => properties.includes(key)
                                        )
                                    );

                                if (!valid) {
                                    return reject(
                                        new RouterOSRestError(
                                            'Resposta REST fora do formato permitido.',
                                            ROUTING_PROPERTIES[endpoint] ? 'INVALID_ROUTING_RESPONSE' : 'INVALID_WIREGUARD_RESPONSE'
                                        )
                                    );
                                }
                            }

                            resolve(parsed);
                        } catch {
                            reject(
                                new RouterOSRestError(
                                    'Resposta JSON inválida.',
                                    'INVALID_JSON'
                                )
                            );
                        }
                    });
                });

                const timer = setTimeout(() => {
                    request.destroy(
                        new RouterOSRestError(
                            'Tempo limite da consulta REST excedido.',
                            'TIMEOUT'
                        )
                    );
                }, REQUEST_TIMEOUT);

                request.on('close', () => {
                    clearTimeout(timer);
                });

                request.on('error', (error) => {
                    clearTimeout(timer);

                    if (error instanceof RouterOSRestError) {
                        return reject(error);
                    }

                    reject(
                        new RouterOSRestError(
                            error.message,
                            error.code || 'CONNECTION_ERROR'
                        )
                    );
                });

                request.end(payload ?? undefined);
            });
        } finally {
            agent?.destroy();
            tunnel?.destroy();
        }
    }

    getResources() {
        return this.request('/system/resource');
    }

    getIdentity() {
        return this.request('/system/identity');
    }

    getInterfaces() {
        return this.request('/interface');
    }

    getIpAddresses() {
        return this.request('/ip/address');
    }

    getRoutes() {
        return this.request('/ip/route');
    }

    getRoutingTables() {
        return this.request('/routing/table');
    }

    getRoutingRules() {
        return this.request('/routing/rule');
    }

    getMangleActions() {
        return this.request('/ip/firewall/mangle');
    }

    getWireGuardInterfaces() {
        return this.request('/interface/wireguard');
    }

    getWireGuardPeers() {
        return this.request('/interface/wireguard/peers');
    }

    ping({ address, interfaceName, sourceAddress }) {
        const allowedTargets = [
            '8.8.8.8',
            '1.1.1.1'
        ];

        if (!allowedTargets.includes(address)) {
            throw new Error('Destino de monitoramento inválido.');
        }

        if (
            typeof interfaceName !== 'string' ||
            interfaceName.trim().length === 0 ||
            interfaceName.length > 255
        ) {
            throw new Error('Interface inválida.');
        }

        if (require('node:net').isIP(sourceAddress) !== 4) {
            throw new Error('Endereço de origem inválido.');
        }

        return this.request('/ping', {
            address,
            interface: interfaceName,
            'src-address': sourceAddress,
            count: '3',
            interval: '300ms'
        });
    }
}

module.exports = {
    RouterOSRestClient,
    RouterOSRestError
};