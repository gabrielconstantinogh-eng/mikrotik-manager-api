
const crypto = require('node:crypto');
const pool = require('../../config/database');
const { verifyPassword } = require('../../shared/security/passwordService');

const ACCESS_TOKEN_TTL = process.env.JWT_ACCESS_TTL || '15m';
const REFRESH_TOKEN_DAYS = Number(process.env.REFRESH_TOKEN_DAYS || 7);

function createRefreshToken() {
    return crypto.randomBytes(64).toString('hex');
}

function hashRefreshToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function getExpirationDate() {
    return new Date(
        Date.now() + REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000
    );
}

async function registerAudit(actorUserId, action, entityType, entityId, ipAddress) {
    await pool.query(
        `INSERT INTO audit_logs
            (actor_user_id, action, entity_type, entity_id, ip_address)
         VALUES ($1, $2, $3, $4, $5)`,
        [actorUserId, action, entityType, entityId, ipAddress || null]
    );
}

async function authenticate(username, password, ipAddress) {
    const normalizedUsername = username.trim();

    const result = await pool.query(
        `SELECT id, username, password_hash, is_active
         FROM users
         WHERE LOWER(username) = LOWER($1)
         LIMIT 1`,
        [normalizedUsername]
    );

    const user = result.rows[0];

    if (!user) {
        await registerAudit(null, 'login.failed', 'user', null, ipAddress);
        return null;
    }

    const passwordMatches = await verifyPassword(
        user.password_hash,
        password
    );

    if (!passwordMatches || !user.is_active) {
        await registerAudit(user.id, 'login.failed', 'user', user.id, ipAddress);
        return null;
    }

    const refreshToken = createRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);
    const expiresAt = getExpirationDate();

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const sessionResult = await client.query(
            `INSERT INTO user_sessions
                (user_id, refresh_token_hash, expires_at)
             VALUES ($1, $2, $3)
             RETURNING id`,
            [user.id, refreshTokenHash, expiresAt]
        );

        await client.query(
            `UPDATE users
             SET last_login_at = NOW()
             WHERE id = $1`,
            [user.id]
        );

        await client.query(
            `INSERT INTO audit_logs
                (actor_user_id, action, entity_type, entity_id, ip_address)
             VALUES ($1, $2, $3, $4, $5)`,
            [user.id, 'login.success', 'user', user.id, ipAddress || null]
        );

        await client.query('COMMIT');

        return {
            user: {
                id: user.id,
                username: user.username
            },
            sessionId: sessionResult.rows[0].id,
            refreshToken,
            refreshTokenExpiresAt: expiresAt
        };
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function refreshSession(refreshToken, ipAddress) {
    if (typeof refreshToken !== 'string' || refreshToken.length !== 128) {
        return null;
    }

    const oldHash = hashRefreshToken(refreshToken);
    const newRefreshToken = createRefreshToken();
    const newHash = hashRefreshToken(newRefreshToken);
    const expiresAt = getExpirationDate();

    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const result = await client.query(
            `SELECT
                s.id AS session_id,
                s.user_id,
                u.username,
                u.is_active
             FROM user_sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.refresh_token_hash = $1
               AND s.revoked_at IS NULL
               AND s.expires_at > NOW()
             FOR UPDATE OF s`,
            [oldHash]
        );

        const session = result.rows[0];

        if (!session || !session.is_active) {
            await client.query('ROLLBACK');
            return null;
        }

        await client.query(
            `UPDATE user_sessions
             SET refresh_token_hash = $1,
                 expires_at = $2
             WHERE id = $3`,
            [newHash, expiresAt, session.session_id]
        );

        await client.query(
            `INSERT INTO audit_logs
                (actor_user_id, action, entity_type, entity_id, ip_address)
             VALUES ($1, $2, $3, $4, $5)`,
            [
                session.user_id,
                'session.refresh',
                'user',
                session.user_id,
                ipAddress || null
            ]
        );

        await client.query('COMMIT');

        return {
            user: {
                id: session.user_id,
                username: session.username
            },
            sessionId: session.session_id,
            refreshToken: newRefreshToken,
            refreshTokenExpiresAt: expiresAt
        };
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function revokeSession(sessionId, userId, ipAddress) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        const result = await client.query(
            `UPDATE user_sessions
             SET revoked_at = NOW()
             WHERE id = $1
               AND user_id = $2
               AND revoked_at IS NULL`,
            [sessionId, userId]
        );

        if (result.rowCount > 0) {
            await client.query(
                `INSERT INTO audit_logs
                    (actor_user_id, action, entity_type, entity_id, ip_address)
                 VALUES ($1, $2, $3, $4, $5)`,
                [userId, 'session.logout', 'user', userId, ipAddress || null]
            );
        }

        await client.query('COMMIT');

        return result.rowCount > 0;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

module.exports = {
    authenticate,
    refreshSession,
    revokeSession,
    ACCESS_TOKEN_TTL
};
