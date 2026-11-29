
const {
    authenticate,
    refreshSession,
    revokeSession,
    ACCESS_TOKEN_TTL
} = require('./authService');

async function authRoutes(app) {
    // Login
    app.post('/auth/login', {
        config: {
            rateLimit: {
                max: 5,
                timeWindow: '1 minute'
            }
        },
        schema: {
            body: {
                type: 'object',
                additionalProperties: false,
                required: ['username', 'password'],
                properties: {
                    username: { type: 'string', minLength: 3, maxLength: 50 },
                    password: { type: 'string', minLength: 1, maxLength: 256 }
                }
            }
        }
    }, async (request, reply) => {
        const result = await authenticate(
            request.body.username,
            request.body.password,
            request.ip
        );

        if (!result) {
            return reply.code(401).send({
                error: 'Credenciais inválidas.'
            });
        }

        const accessToken = app.jwt.sign({
            sub: String(result.user.id),
            username: result.user.username,
            sid: String(result.sessionId)
        }, {
            expiresIn: ACCESS_TOKEN_TTL
        });

        return {
            user: result.user,
            accessToken,
            tokenType: 'Bearer',
            expiresIn: ACCESS_TOKEN_TTL,
            refreshToken: result.refreshToken,
            refreshTokenExpiresAt: result.refreshTokenExpiresAt
        };
    });

    // Renovação de tokens
    app.post('/auth/refresh', {
        config: {
            rateLimit: {
                max: 10,
                timeWindow: '1 minute'
            }
        },
        schema: {
            body: {
                type: 'object',
                additionalProperties: false,
                required: ['refreshToken'],
                properties: {
                    refreshToken: {
                        type: 'string',
                        minLength: 128,
                        maxLength: 128
                    }
                }
            }
        }
    }, async (request, reply) => {
        const result = await refreshSession(
            request.body.refreshToken,
            request.ip
        );

        if (!result) {
            return reply.code(401).send({
                error: 'Sessão inválida ou expirada.'
            });
        }

        const accessToken = app.jwt.sign({
            sub: String(result.user.id),
            username: result.user.username,
            sid: String(result.sessionId)
        }, {
            expiresIn: ACCESS_TOKEN_TTL
        });

        return {
            user: result.user,
            accessToken,
            tokenType: 'Bearer',
            expiresIn: ACCESS_TOKEN_TTL,
            refreshToken: result.refreshToken,
            refreshTokenExpiresAt: result.refreshTokenExpiresAt
        };
    });

    // Logout
    app.post('/auth/logout', {
        preHandler: [app.authenticate]
    }, async (request, reply) => {
        await revokeSession(
            request.user.sid,
            request.user.sub,
            request.ip
        );

        return {
            status: 'success',
            message: 'Sessão encerrada.'
        };
    });
}

module.exports = authRoutes;
