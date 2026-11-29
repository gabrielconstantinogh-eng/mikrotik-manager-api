
const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const NONCE_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

function getEncryptionKey() {
    const encodedKey = process.env.EQUIPMENT_ENCRYPTION_KEY;

    if (typeof encodedKey !== 'string' || encodedKey.length === 0) {
        throw new Error('Chave de criptografia dos equipamentos não configurada.');
    }

    const key = Buffer.from(encodedKey, 'base64');

    if (
        key.length !== 32 ||
        key.toString('base64') !== encodedKey
    ) {
        throw new Error('Chave de criptografia dos equipamentos inválida.');
    }

    return key;
}

function encryptPassword(password) {
    if (typeof password !== 'string' || password.length === 0) {
        throw new Error('Senha inválida para criptografia.');
    }

    const nonce = crypto.randomBytes(NONCE_LENGTH);
    const cipher = crypto.createCipheriv(
        ALGORITHM,
        getEncryptionKey(),
        nonce
    );

    const ciphertext = Buffer.concat([
        cipher.update(password, 'utf8'),
        cipher.final()
    ]);

    const authTag = cipher.getAuthTag();

    return {
        ciphertext,
        nonce,
        authTag
    };
}

function decryptPassword({ ciphertext, nonce, authTag }) {
    if (
        !Buffer.isBuffer(ciphertext) ||
        !Buffer.isBuffer(nonce) ||
        !Buffer.isBuffer(authTag) ||
        nonce.length !== NONCE_LENGTH ||
        authTag.length !== AUTH_TAG_LENGTH ||
        ciphertext.length === 0
    ) {
        throw new Error('Dados criptográficos dos equipamentos inválidos.');
    }

    const decipher = crypto.createDecipheriv(
        ALGORITHM,
        getEncryptionKey(),
        nonce
    );

    decipher.setAuthTag(authTag);

    const plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final()
    ]);

    return plaintext.toString('utf8');
}

module.exports = {
    encryptPassword,
    decryptPassword
};
