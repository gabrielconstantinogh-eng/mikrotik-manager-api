
require('dotenv').config({
    path: require('node:path').resolve(__dirname, '../.env')
});

const readline = require('node:readline/promises');
const pool = require('../src/config/database');
const { hashPassword } = require('../src/shared/security/passwordService');

function readHidden(prompt) {
    return new Promise((resolve, reject) => {
        const stdin = process.stdin;
        let value = '';

        if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
            reject(new Error('Execute em um terminal interativo.'));
            return;
        }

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
            await rl.question('Usuário que terá a senha redefinida: ')
        ).trim();

        if (username.length < 3 || username.length > 50) {
            throw new Error('Nome de usuário inválido.');
        }

        rl.close();

        const password = await readHidden('Nova senha (mínimo 12 caracteres): ');
        const confirmation = await readHidden('Confirme a nova senha: ');

        if (password !== confirmation) {
            throw new Error('As senhas não correspondem.');
        }

        const passwordHash = await hashPassword(password);
        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            const result = await client.query(
                `UPDATE users
                 SET password_hash = $1
                 WHERE LOWER(username) = LOWER($2)
                 RETURNING id, username`,
                [passwordHash, username]
            );

            if (result.rowCount === 0) {
                throw new Error('Usuário não encontrado.');
            }

            // Revoga todas as sessões anteriores do usuário.
            await client.query(
                `UPDATE user_sessions
                 SET revoked_at = NOW()
                 WHERE user_id = $1
                   AND revoked_at IS NULL`,
                [result.rows[0].id]
            );

            await client.query(
                `INSERT INTO audit_logs
                    (actor_user_id, action, entity_type, entity_id, details)
                 VALUES ($1, $2, $3, $4, $5)`,
                [
                    result.rows[0].id,
                    'password.reset',
                    'user',
                    result.rows[0].id,
                    JSON.stringify({ method: 'administrative_script' })
                ]
            );

            await client.query('COMMIT');

            console.log(
                `\nSenha redefinida com sucesso para "${result.rows[0].username}".`
            );
            console.log('Todas as sessões anteriores foram revogadas.');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    } finally {
        if (!rl.closed) {
            rl.close();
        }

        await pool.end();
    }
}

main().catch((error) => {
    console.error('\nErro:', error.message);
    process.exitCode = 1;
});
