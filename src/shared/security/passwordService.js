const argon2 = require('argon2');

const HASH_OPTIONS = {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1
};

async function hashPassword(password) {
    if (typeof password !== 'string' || password.length < 12) {
        throw new Error('A senha deve ter pelo menos 12 caracteres.');
    }

    return argon2.hash(password, HASH_OPTIONS);
}

async function verifyPassword(passwordHash, password) {
    return argon2.verify(passwordHash, password);
}

module.exports = {
    hashPassword,
    verifyPassword
};
