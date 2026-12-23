
'use strict';

class TelegramApiError extends Error {
    constructor(code, retryAfter = null) {
        super(`Telegram API: ${code}`);

        this.name = 'TelegramApiError';
        this.code = code;
        this.retryAfter = retryAfter;
    }
}

function createTelegramClient({
    token,
    fetchImpl = globalThis.fetch
} = {}) {
    if (
        typeof token !== 'string' ||
        !/^[0-9]+:[A-Za-z0-9_-]+$/.test(token)
    ) {
        throw new Error('Invalid Telegram bot token');
    }

    if (typeof fetchImpl !== 'function') {
        throw new Error('Fetch unavailable');
    }

    const baseUrl = `https://api.telegram.org/bot${token}`;

    async function request(
        method,
        body = {},
        { signal, timeoutMs = 15000 } = {}
    ) {
        const timeout = AbortSignal.timeout(timeoutMs);

        const requestSignal = signal
            ? AbortSignal.any([signal, timeout])
            : timeout;

        let response;
        let data;

        try {
            response = await fetchImpl(
                `${baseUrl}/${method}`,
                {
                    method: 'POST',
                    redirect: 'error',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(body),
                    signal: requestSignal
                }
            );

            data = await response.json();

        } catch {
            throw new TelegramApiError('UNKNOWN_OUTCOME');
        }

        if (!response.ok || data?.ok !== true) {
            const status = response.ok
                ? data?.error_code
                : response.status;

            if (status === 429) {
                const delay = data?.parameters?.retry_after;

                throw new TelegramApiError(
                    'RATE_LIMITED',
                    Number.isSafeInteger(delay) && delay > 0
                        ? delay
                        : null
                );
            }

            if (status === 401) {
                throw new TelegramApiError(
                    'INVALID_CREDENTIALS'
                );
            }

            if (status === 403) {
                throw new TelegramApiError(
                    'FORBIDDEN'
                );
            }

            if (status === 400) {
                throw new TelegramApiError(
                    'BAD_REQUEST'
                );
            }

            if (status === 409) {
                throw new TelegramApiError(
                    'POLLING_CONFLICT'
                );
            }

            throw new TelegramApiError(
                'UNKNOWN_OUTCOME'
            );
        }

        return data.result;
    }

    async function getMe(options = {}) {
        const result = await request('getMe', {}, options);

        if (
            result?.is_bot !== true ||
            typeof result.username !== 'string'
        ) {
            throw new TelegramApiError('INVALID_RESPONSE');
        }

        return Object.freeze({
            username: result.username,
            name: result.first_name,
            ...(Number.isSafeInteger(result.id) && result.id > 0
                ? { id: String(result.id) } : {})
        });
    }

    async function getUpdates({
        offset,
        timeout = 20,
        signal
    } = {}) {
        if (
            !Number.isInteger(timeout) ||
            timeout < 0 ||
            timeout > 30
        ) {
            throw new Error('Invalid polling timeout');
        }

        const body = {
            timeout,
            limit: 100,
            allowed_updates: ['message']
        };

        if (offset !== undefined) {
            if (
                !Number.isSafeInteger(offset) ||
                offset < 0
            ) {
                throw new Error('Invalid update offset');
            }

            body.offset = offset;
        }

        const result = await request(
            'getUpdates',
            body,
            {
                signal,
                timeoutMs: (timeout + 10) * 1000
            }
        );

        if (!Array.isArray(result)) {
            throw new TelegramApiError('INVALID_RESPONSE');
        }

        return result;
    }

    async function sendMessage({
        chatId,
        text,
        signal
    } = {}) {
        if (
            typeof chatId !== 'string' ||
            !/^[1-9][0-9]{0,18}$/.test(chatId) ||
            BigInt(chatId) > 9223372036854775807n
        ) {
            throw new Error('Invalid private chat ID');
        }

        if (
            typeof text !== 'string' ||
            text.trim().length === 0 ||
            text.length > 4096
        ) {
            throw new Error('Invalid Telegram message');
        }

        const result = await request(
            'sendMessage',
            {
                chat_id: chatId,
                text,
                link_preview_options: {
                    is_disabled: true
                }
            },
            { signal }
        );

        if (
            !Number.isSafeInteger(result?.message_id) ||
            String(result?.chat?.id) !== chatId
        ) {
            throw new TelegramApiError('UNKNOWN_OUTCOME');
        }

        return Object.freeze({
            messageId: result.message_id
        });
    }

    return Object.freeze({
        getMe,
        getUpdates,
        sendMessage
    });
}

module.exports = {
    createTelegramClient,
    TelegramApiError
};
