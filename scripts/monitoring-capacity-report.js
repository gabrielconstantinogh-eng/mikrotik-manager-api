require('dotenv').config({ quiet: true });

const pool = require('../src/config/database');
const {
    DEFAULT_POLICY,
    calculateCutoffs
} = require('../src/modules/monitoring/retention/metricRetentionService');

async function report() {
    const client = await pool.connect();

    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query("SET LOCAL statement_timeout = '15s'");

        const { rows: [database] } = await client.query(`
            SELECT pg_database_size(current_database())::TEXT AS "sizeBytes",
                   transaction_timestamp() AS "sampledAt"
        `);
        const { rows: tables } = await client.query(`
            SELECT relname AS name,
                   pg_table_size(relid)::TEXT AS "tableBytes",
                   pg_indexes_size(relid)::TEXT AS "indexBytes",
                   pg_total_relation_size(relid)::TEXT AS "totalBytes",
                   n_live_tup::TEXT AS "estimatedLiveRows",
                   n_dead_tup::TEXT AS "estimatedDeadRows",
                   last_autovacuum AS "lastAutovacuum",
                   autovacuum_count::TEXT AS "autovacuumCount"
            FROM pg_stat_user_tables
            WHERE schemaname = current_schema()
              AND starts_with(relname, 'monitoring_')
            ORDER BY relname
        `);
        const { rows: indexes } = await client.query(`
            SELECT relname AS "table", indexrelname AS name,
                   pg_relation_size(indexrelid)::TEXT AS "sizeBytes"
            FROM pg_stat_user_indexes
            WHERE schemaname = current_schema()
              AND starts_with(relname, 'monitoring_')
            ORDER BY relname, indexrelname
        `);
        const { rows: [oldest] } = await client.query(`
            SELECT (SELECT MIN(collected_at) FROM monitoring_metrics) AS raw,
                (SELECT MIN(bucket_start) FROM monitoring_metric_rollups
                 WHERE resolution_seconds = 300) AS "5m",
                (SELECT MIN(bucket_start) FROM monitoring_metric_rollups
                 WHERE resolution_seconds = 3600) AS "1h"
        `);

        await client.query('COMMIT');

        return {
            database,
            retention: {
                policy: DEFAULT_POLICY,
                cutoffs: calculateCutoffs(database.sampledAt)
            },
            oldest,
            tables,
            indexes
        };
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

report()
    .then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => {
        console.error('Falha ao gerar relatório de capacidade:', error.code ?? error.message);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
