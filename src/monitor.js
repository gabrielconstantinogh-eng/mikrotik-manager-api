
require('dotenv').config();

const pool = require('./config/database');

const MonitoringScheduler = require(
    './modules/monitoring/monitoringScheduler'
);

const scheduler = new MonitoringScheduler();

let shuttingDown = false;

async function start() {
    try {
        await pool.query('SELECT 1');

        console.log(
            '[MONITOR] PostgreSQL conectado.'
        );

        scheduler.start();

    } catch (error) {
        console.error(
            '[MONITOR] Falha na inicialização:',
            error.code ?? 'STARTUP_ERROR'
        );

        await pool.end();

        process.exitCode = 1;
    }
}

async function shutdown(signal) {
    if (shuttingDown) {
        return;
    }

    shuttingDown = true;

    console.log(
        `[MONITOR] Encerramento solicitado: ${signal}`
    );

    try {
        await scheduler.stop();

        await pool.end();

        console.log(
            '[MONITOR] Conexões PostgreSQL encerradas.'
        );

    } catch (error) {
        console.error(
            '[MONITOR] Erro no encerramento:',
            error.code ?? 'SHUTDOWN_ERROR'
        );

        process.exitCode = 1;
    }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

start();
