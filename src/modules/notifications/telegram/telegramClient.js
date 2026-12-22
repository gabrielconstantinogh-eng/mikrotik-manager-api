
'use strict';

function createTelegramClient({
    token,
    fetchImpl = globalThis.fetch,
    timeoutMs = 15000
} = {}) {
    if (
        typeof token !== 'string' ||
        !/^[0-9]+:[A-Za-z0-9_-]+$/.test(token)
    ) {
        throw Error('Invalid Telegram bot token');
    }

    if (
        typeof fetchImpl !== 'function' ||
        !Number.isSafeInteger(timeoutMs) ||
        timeoutMs < 1000 ||
        timeoutMs > 60000
    ) {
        throw Error('Invalid Telegram client configuration');
    }

    async function request(method, body, signal, deadline = timeoutMs) {
        try {
            const timeout = AbortSignal.timeout(deadline);

            const response = await fetchImpl(
                `https://api.telegram.org/bot${token}/${method}`,
                {
                    method: 'POST',
                    redirect: 'error',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(body),
                    signal: signal
                        ? AbortSignal.any([signal, timeout])
                        : timeout
                }
            );

            const data = await response.json();

            if (response.ok && data?.ok === true) {
                return {
                    outcome: 'delivered',
                    result: data.result
                };
            }

            const code = response.ok
                ? data?.error_code
                : response.status;

            if (code === 429) {
                const retryAfter = data?.parameters?.retry_after;

                return {
                    outcome: 'rate_limited',
                    retryAfterSeconds:
                        Number.isSafeInteger(retryAfter) &&
                        retryAfter > 0
                            ? retryAfter
                            : null
                };
            }

            if ([400, 401, 403, 404].includes(code)) {
                return {
                    outcome: 'permanent_failure'
                };
            }

            if (code >= 500 && code <= 599) {
                return {
                    outcome: 'temporary_failure'
                };
            }

            return { outcome: 'unknown' };

        } catch {
            // Never expose URLs, tokens or provider error bodies.
            // A failed request may have reached the provider.
            return { outcome: 'unknown' };
        }
    }

    async function getMe({ signal } = {}) {
        return request('getMe', {}, signal);
    }

    async function getUpdates({
        offset,
        timeout = 20,
        signal
    } = {}) {
        if (
            !Number.isSafeInteger(timeout) ||
            timeout < 0 ||
            timeout > 30
        ) {
            throw Error('Invalid polling timeout');
        }

        if (
            offset !== undefined &&
            (!Number.isSafeInteger(offset) || offset < 0)
        ) {
            throw Error('Invalid update offset');
        }

        return request(
            'getUpdates',
            {
                offset,
                timeout,
                limit: 100,
                allowed_updates: ['message']
            },
            signal,
            Math.max(timeoutMs, (timeout + 10) * 1000)
        );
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
            throw Error('Invalid private chat ID');
        }

        if (
            typeof text !== 'string' ||
            text.trim().length === 0 ||
            text.length > 4096
        ) {
            throw Error('Invalid Telegram message');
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
            signal
        );

        if (result.outcome === 'delivered') {
            if (!Number.isSafeInteger(result.result?.message_id)) {
                return { outcome: 'unknown' };
            }

            return {
                outcome: 'delivered',
                messageId: result.result.message_id
            };
        }

        return result;
    }

    return Object.freeze({
        getMe,
        getUpdates,
        sendMessage
    });
}

module.exports = { createTelegramClient };
