const { randomBytes, createHash } = require('node:crypto');

const MAX_ID = 9223372036854775807n;
const TOKEN_TTL_MINUTES = 30;

class ProvisioningError extends Error {
    constructor(statusCode, code, message) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
    }
}

function invalid(message) {
    return new ProvisioningError(400, 'INVALID_PROVISIONING_INPUT', message);
}

function validateId(value) {
    if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value)
        || BigInt(value) > MAX_ID) throw invalid('ID inválido.');
    return value;
}

function validateRequest(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)
        || Object.keys(data).some(key => !['name', 'description'].includes(key))) {
        throw invalid('Dados de provisionamento inválidos.');
    }
    if (typeof data.name !== 'string' || !data.name.trim()
        || data.name.trim().length > 150 || /[\x00-\x1f\x7f]/.test(data.name)) {
        throw invalid('Nome inválido.');
    }
    const description = data.description ?? '';
    if (typeof description !== 'string' || description.length > 2000
        || description.includes('\x00')) throw invalid('Descrição inválida.');
    return { name: data.name.trim(), description };
}

function validatePage({ limit = 50, offset = 0 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100
        || !Number.isInteger(offset) || offset < 0 || offset > 10000) {
        throw invalid('Paginação inválida.');
    }
    return { limit, offset };
}

function hashToken(token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)
        || Buffer.from(token, 'base64url').length !== 32
        || Buffer.from(token, 'base64url').toString('base64url') !== token) {
        throw invalid('Token de ativação inválido.');
    }
    return createHash('sha256').update(token, 'ascii').digest();
}

function issueToken() {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: hashToken(token) };
}

function validatePublicKey(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) {
        throw invalid('Chave pública WireGuard inválida.');
    }
    const decoded = Buffer.from(value, 'base64');
    if (decoded.length !== 32 || decoded.toString('base64') !== value
        || decoded.every(byte => byte === 0)) throw invalid('Chave pública WireGuard inválida.');
    return value;
}

module.exports = {
    ProvisioningError, TOKEN_TTL_MINUTES, validateId, validateRequest,
    validatePage, issueToken, hashToken, validatePublicKey
};
