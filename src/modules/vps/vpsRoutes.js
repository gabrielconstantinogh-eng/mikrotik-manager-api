const { performance } = require('node:perf_hooks');
const { collectVpsStatus } = require('./vpsStatus');

module.exports = async function vpsRoutes(app, { pool, collect = collectVpsStatus }) {
    const operators = new Set((process.env.VPS_STATUS_USER_IDS || '')
        .split(',').map((id) => id.trim()).filter(Boolean));
    const wireguardInterface = process.env.VPS_WIREGUARD_INTERFACE;
    let pending;
    let snapshot;
    let expiresAt = 0;

    app.get('/vps/status', {
        preHandler: app.authenticate,
        config: { rateLimit: { max: 30, timeWindow: '1 minute', hook: 'preHandler',
            keyGenerator: (request) => request.user?.sub ?? request.ip } }
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        if (!operators.has(String(request.user.sub))) {
            return reply.code(403).send({ error: 'Acesso ao estado da VPS não autorizado.' });
        }

        if (performance.now() < expiresAt) return snapshot;

        pending ??= collect(pool, wireguardInterface).then((status) => {
            snapshot = status;
            expiresAt = performance.now() + 5000;
            return status;
        }).finally(() => {
            pending = undefined;
        });
        return pending;
    });
};
