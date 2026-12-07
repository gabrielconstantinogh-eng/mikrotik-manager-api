const https = require('node:https');
const fs = require('node:fs');
const net = require('node:net');

const CA_PATH =
    '/etc/mikrotik-manager/trust/routeros-ca.crt.pem';

const DEFAULT_PORT = 8443;
const REQUEST_TIMEOUT = 10000;
const MAX_RESPONSE_SIZE = 5 * 1024 * 1024;

const ALLOWED_ENDPOINTS = new Set([
    '/system/resource',
    '/system/identity',
    '/interface',
    '/ip/address',
    '/ip/route',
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
        password
    }) {
        if (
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

        this.ca = fs.readFileSync(CA_PATH);
    }

    request(endpoint, body = null) {
        if (!ALLOWED_ENDPOINTS.has(endpoint)) {
            return Promise.reject(
                new RouterOSRestError(
                    'Endpoint REST não permitido.',
                    'INVALID_ENDPOINT'
                )
            );
        }

        return new Promise((resolve, reject) => {
            const authorization = Buffer.from(
                `${this.username}:${this.password}`,
                'utf8'
            ).toString('base64');

            const isPing = endpoint === '/ping';

            if (isPing && body === null) {
                throw new Error('Parâmetros de ping obrigatórios.');
            }

            if (!isPing && body !== null) {
                throw new Error('Corpo de requisição não permitido.');
            }

            const payload = isPing
                ? JSON.stringify(body)
                : null;

            const properties =
                WIREGUARD_PROPERTIES[endpoint];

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
                                        'Resposta WireGuard fora do formato permitido.',
                                        'INVALID_WIREGUARD_RESPONSE'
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