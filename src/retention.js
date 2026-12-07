require('dotenv').config();

const pool = require('./config/database');

const {
    runMetricRetention
} = require(
    './modules/monitoring/retention/metricRetentionService'
);

function log(message) {
    console.log(
        `[${new Date().toISOString()}] ` +
        `[RETENTION] ${message}`
    );
}

async function main() {
    log('Rotina de retenção iniciada.');

    await pool.query('SELECT 1');

    const result = await runMetricRetention();

    if (result.skipped) {
        log(
            'Execução ignorada: outra instância ativa.'
        );

        return;
    }

    log(
        `Métricas brutas processadas: ` +
        `${result.raw.sourceRows}`
    );

    log(
        `Agregações de 5 minutos escritas: ` +
        `${result.raw.rollupsWritten}`
    );

    log(
        `Agregações de 5 minutos processadas: ` +
        `${result.fiveMinute.sourceRows}`
    );

    log(
        `Agregações horárias escritas: ` +
        `${result.fiveMinute.rollupsWritten}`
    );

    log(
        `Agregações horárias expiradas: ` +
        `${result.hourly.deletedRows}`
    );

    if (
        result.raw.limitReached ||
        result.fiveMinute.limitReached ||
        result.hourly.limitReached
    ) {
        log(
            'Limite de lotes atingido. ' +
            'O processamento continuará na próxima execução.'
        );
    }

    log(
        `Rotina concluída em ${result.durationMs} ms.`
    );
}

main()
    .catch(error => {
        console.error(
            `[${new Date().toISOString()}] ` +
            `[RETENTION] Falha na execução: ` +
            `${error.code ?? 'RETENTION_ERROR'}`
        );

        process.exitCode = 1;
    })
    .finally(async () => {
        await pool.end();
    });
