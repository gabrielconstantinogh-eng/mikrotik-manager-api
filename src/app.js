require('dotenv').config();

const Fastify = require('fastify');
const jwt = require('@fastify/jwt');
const rateLimit = require('@fastify/rate-limit');

const pool = require('./config/database');
const authRoutes = require('./modules/auth/authRoutes');

const equipmentRoutes = require('./modules/equipments/equipmentRoutes');
const monitoringRoutes = require('./modules/monitoring/routes/monitoringRoutes');
const vpsRoutes = require('./modules/vps/vpsRoutes');
const provisioningRoutes = require('./modules/provisioning/provisioningRoutes');
const bootstrapRoutes = require('./modules/bootstrap/bootstrapRoutes');

const app = Fastify({
    logger: true,
    trustProxy: false
});

async function start() {
    try {
        if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 64) {
            throw new Error('JWT_SECRET ausente ou muito curto.');
        }

        await app.register(jwt, {
            secret: process.env.JWT_SECRET
        });

        
app.decorate('authenticate', async function (request, reply) {
    try {
        await request.jwtVerify();

        const userId = request.user.sub;
        const sessionId = request.user.sid;

        if (!userId || !sessionId) {
            return reply.code(401).send({
                error: 'Sessão inválida.'
            });
        }

        const result = await pool.query(
            `SELECT 1
             FROM user_sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.id = $1
               AND s.user_id = $2
               AND s.revoked_at IS NULL
               AND s.expires_at > NOW()
               AND u.is_active = TRUE`,
            [sessionId, userId]
        );

        if (result.rowCount === 0) {
            return reply.code(401).send({
                error: 'Sessão revogada ou expirada.'
            });
        }
    } catch (error) {
        return reply.code(401).send({
            error: 'Token inválido ou expirado.'
        });
    }
});


        await app.register(rateLimit, {
            global: false
        });

        const gatewayEnabled = process.env.PROVISIONING_ENABLED === '1' &&
            process.env.MKM_ADMIN_GATEWAY_ENABLED === '1';
        const gatewayStreamEnabled = gatewayEnabled &&
            process.env.MKM_GATEWAY_STREAM_ENABLED === '1';
        // WebSocket plugin must be installed before the HTTP routes.
        if (gatewayStreamEnabled) {
            const { websocketOptions } = require('./modules/gateway/gatewayStreamRoutes');
            await app.register(require('@fastify/websocket'), websocketOptions());
        }

        await app.register(authRoutes);

        await app.register(equipmentRoutes);
        await app.register(monitoringRoutes);
        // Notification UI contracts; writes independently opt-in, no provider credentials.
        if (process.env.MKM_NOTIFICATION_API_ENABLED === '1') {
            await app.register(require('./modules/notifications/notificationReadRoutes'), { pool });
            if (process.env.MKM_NOTIFICATION_CONFIG_ENABLED === '1') {
                await app.register(require('./modules/notifications/notificationConfigRoutes'), { pool });
                if (process.env.MKM_NOTIFICATION_ENROLLMENT_API_ENABLED === '1') {
                    const { createEnrollmentClient } = require('./modules/notifications/runtime/enrollmentTransport');
                    await app.register(require('./modules/notifications/notificationEnrollmentRoutes'), { pool, broker: createEnrollmentClient() });
                }
            }
        }
        await app.register(vpsRoutes, { pool });
        if (process.env.PROVISIONING_ENABLED === '1') {
            await app.register(provisioningRoutes, { pool });
            if (process.env.MKM_DECOMMISSION_ENABLED === '1') {
                await app.register(require('./modules/provisioning/decommissionRoutes'), { pool });
            }
            if (process.env.MKM_BOOTSTRAP_ENABLED === '1') {
                await app.register(bootstrapRoutes, { pool });
            }
        }

        // Both gateway features are disabled by default.
        if (gatewayEnabled) {
            await app.register(require('./modules/gateway/gatewayRoutes'), { pool });
            if (gatewayStreamEnabled) {
                const { gatewayStreamRoutes } = require('./modules/gateway/gatewayStreamRoutes');
                await app.register(gatewayStreamRoutes);
            }
        }

        app.get('/health', async (request, reply) => {
            try {
                const result = await pool.query(
                    'SELECT NOW() AS server_time'
                );

                return {
                    status: 'online',
                    database: 'connected',
                    serverTime: result.rows[0].server_time
                };
            } catch (error) {
                request.log.error(error);

                return reply.code(503).send({
                    status: 'error',
                    database: 'disconnected'
                });
            }
        });

        await app.listen({
            port: Number(process.env.PORT),
            host: process.env.HOST
        });

        app.log.info('Mikrotik Manager API iniciada.');
    } catch (error) {
        app.log.error(error);
        process.exit(1);
    }
}

async function shutdown() {
    try {
        await app.close();
        await pool.end();
    } finally {
        process.exit(0);
    }
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start();

