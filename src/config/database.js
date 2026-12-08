const pg = require('pg');
const { readPoolMax } = require('../modules/monitoring/engine/engineConfig');

const pool = new pg.Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,

    max: readPoolMax(),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
});

pool.on('error', (error) => {
    console.error('Erro inesperado no pool PostgreSQL:', error.message);
});

module.exports = pool;
