
require('dotenv').config();

const pool = require('./config/database');

const MonitoringScheduler = require(
    './modules/monitoring/engine/monitoringScheduler'
);

const {
    acquireMonitoringLock
} = require(
    './modules/monitoring/engine/monitoringLockService'
);

const scheduler = new MonitoringScheduler();

let lock = null;
let startup = null;
let closing = null;

async function start() {
    lock = await acquireMonitoringLock(
        pool,
        () => {
            console.error(
                '[MONITOR] Lock perdido. Encerramento de segurança.'
            );

            // Não continuar coletando sem exclusividade.
            // O systemd ficará responsável pelo reinício.
            process.exit(1);
        }
    );

    if (!lock) {
        const error = new Error(
            'Outra instância do monitor está ativa.'
        );

        error.code = 'MONITOR_ALREADY_RUNNING';

        throw error;
    }

    console.log(
        '[MONITOR] PostgreSQL conectado.'
    );

    console.log(
        '[MONITOR] Lock exclusivo adquirido.'
    );

    if (!closing) {
        scheduler.start();
    }
}

function shutdown(signal) {
    if (closing) {
        return closing;
    }

    console.log(
        `[MONITOR] Encerramento solicitado: ${signal}`
    );

    closing = (async () => {
        await startup.catch(() => {});

        try {
            await scheduler.stop();
        } finally {
            try {
                if (lock) {
                    await lock.release();

                    console.log(
                        '[MONITOR] Sessão exclusiva encerrada.'
                    );
                }
            } finally {
                await pool.end();
            }
        }

        console.log(
            '[MONITOR] Conexões PostgreSQL encerradas.'
        );
    })();

    closing.catch(error => {
        console.error(
            '[MONITOR] Erro no encerramento:',
            error.code ?? 'SHUTDOWN_ERROR'
        );

        process.exitCode = 1;
    });

    return closing;
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startup = start();

startup.catch(error => {
    console.error(
        '[MONITOR] Falha na inicialização:',
        error.code ?? 'STARTUP_ERROR'
    );

    process.exitCode = 1;

    shutdown('STARTUP_ERROR');
});
