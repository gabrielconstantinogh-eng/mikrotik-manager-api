require('dotenv').config({
    path: require('path').resolve(__dirname, '../.env')
});

const readline = require('node:readline/promises');
const pool = require('../src/config/database');
const { hashPassword } = require('../src/shared/security/passwordService');

function readHidden(prompt) {
    return new Promise((resolve, reject) => {
        const stdin = process.stdin;

        if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
            reject(new Error('Execute o cadastro em um terminal interativo.'));
            return;
        }

        let value = '';

        process.stdout.write(prompt);
        stdin.setRawMode(true);
        stdin.resume();
        stdin.setEncoding('utf8');

        function cleanup() {
            stdin.removeListener('data', onData);
            stdin.setRawMode(false);
            stdin.pause();
            process.stdout.write('\n');
        }

        function onData(key) {
            if (key === '\u0003') {
                cleanup();
                reject(new Error('Operação cancelada.'));
                return;
            }

            if (key === '\r' || key === '\n') {
                cleanup();
                resolve(value);
                return;
            }

            if (key === '\u007f' || key === '\b') {
                value = value.slice(0, -1);
                return;
            }

            if (key >= ' ') {
                value += key;
            }
        }

        stdin.on('data', onData);
    });
}

async function main() {
    const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
     });

    try {
        const username = (
            await rl.question('Nome de usuário: ')
        ).trim();

        rl.close();

        if (username.length < 3 || username.length > 50) {
            throw new Error('O usuário deve ter entre 3 e 50 caracteres.');
        }

        const password = await readHidden('Senha (mínimo 12 caracteres): ');
        const confirmation = await readHidden('Confirme a senha: ');

        if (password !== confirmation) {
            throw new Error('As senhas não correspondem.');
        }

        const passwordHash = await hashPassword(password);

        await pool.query(
            `INSERT INTO users (username, password_hash)
             VALUES ($1, $2)`,
            [username, passwordHash]
        );

        console.log(`\nUsuário "${username}" criado com sucesso!`);

    } finally {
        if (!rl.closed) {
            rl.close();
        }

        await pool.end();
    }
}

main().catch((error) => {
    if (error.code === '23505') {
        console.error('\nEsse nome de usuário já existe.');
    } else {
        console.error('\nErro ao criar usuário:', error.message);
    }

    process.exitCode = 1;
});
