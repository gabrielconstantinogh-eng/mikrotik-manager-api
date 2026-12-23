
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    createTelegramClient
} = require('../../src/modules/notifications/telegram/telegramClient');

const {
    parseTelegramUpdate
} = require('../../src/modules/notifications/telegram/telegramUpdateParser');

const TOKEN = '123456:fake_test_token';

function mockResponse(status, data) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => data
    };
}

function clientWithResponse(status, data) {
    return createTelegramClient({
        token: TOKEN,
        fetchImpl: async () =>
            mockResponse(status, data)
    });
}

function privateUpdate(text = '/start') {
    return {
        update_id: 100,
        message: {
            chat: {
                id: 12345,
                type: 'private'
            },
            from: {
                id: 12345,
                is_bot: false
            },
            text
        }
    };
}

test('Telegram refuses missing token', () => {
    assert.throws(() => createTelegramClient());
});

test('Telegram identifies bot', async () => {
    const client = clientWithResponse(200, {
        ok: true,
        result: {
            is_bot: true,
            username: 'MikrotikManagerAlertsBot',
            first_name: 'Mikrotik Manager'
        }
    });

    const bot = await client.getMe();

    assert.equal(
        bot.username,
        'MikrotikManagerAlertsBot'
    );
});

test('Telegram sends private message', async () => {
    const client = createTelegramClient({
        token: TOKEN,
        fetchImpl: async (url, options) => {
            const body = JSON.parse(options.body);

            assert.ok(url.endsWith('/sendMessage'));
            assert.equal(options.method, 'POST');
            assert.equal(options.redirect, 'error');
            assert.equal(body.chat_id, '12345');
            assert.equal(body.text, 'Test');

            return mockResponse(200, {
                ok: true,
                result: {
                    message_id: 50,
                    chat: { id: 12345 }
                }
            });
        }
    });

    const result = await client.sendMessage({
        chatId: '12345',
        text: 'Test'
    });

    assert.equal(result.messageId, 50);
});

test('Telegram rejects group destinations', async () => {
    const client = clientWithResponse(200, {});

    await assert.rejects(
        client.sendMessage({
            chatId: '-12345',
            text: 'Test'
        }),
        /Invalid private chat ID/
    );
});

test('Telegram handles rate limits', async () => {
    const client = clientWithResponse(429, {
        ok: false,
        error_code: 429,
        parameters: { retry_after: 30 }
    });

    await assert.rejects(
        client.getMe(),
        error =>
            error.code === 'RATE_LIMITED' &&
            error.retryAfter === 30
    );
});

test('Telegram handles blocked bot', async () => {
    const client = clientWithResponse(403, {
        ok: false
    });

    await assert.rejects(
        client.sendMessage({
            chatId: '12345',
            text: 'Test'
        }),
        error => error.code === 'FORBIDDEN'
    );
});

test('Telegram does not leak token on failure', async () => {
    const client = createTelegramClient({
        token: TOKEN,
        fetchImpl: async () => {
            throw new Error(`Secret: ${TOKEN}`);
        }
    });

    await assert.rejects(
        client.getMe(),
        error =>
            error.code === 'UNKNOWN_OUTCOME' &&
            !String(error).includes(TOKEN) &&
            !error.cause
    );
});

test('Telegram polling restricts update types', async () => {
    const client = createTelegramClient({
        token: TOKEN,
        fetchImpl: async (url, options) => {
            const body = JSON.parse(options.body);

            assert.ok(url.endsWith('/getUpdates'));
            assert.equal(body.offset, 101);
            assert.deepEqual(
                body.allowed_updates,
                ['message']
            );

            return mockResponse(200, {
                ok: true,
                result: []
            });
        }
    });

    assert.deepEqual(
        await client.getUpdates({ offset: 101 }),
        []
    );
});

test('Parser accepts private start command', () => {
    assert.deepEqual(
        parseTelegramUpdate(privateUpdate()),
        {
            updateId: 100,
            chatId: '12345',
            command: 'start'
        }
    );
});

test('Parser rejects group messages', () => {
    const update = privateUpdate();
    update.message.chat.type = 'group';

    assert.equal(parseTelegramUpdate(update), null);
});

test('Parser rejects mismatched sender', () => {
    const update = privateUpdate();
    update.message.from.id = 999;

    assert.equal(parseTelegramUpdate(update), null);
});

test('Parser rejects messages from bots', () => {
    const update = privateUpdate();
    update.message.from.is_bot = true;

    assert.equal(parseTelegramUpdate(update), null);
});

test('Parser rejects forwarded messages', () => {
    const update = privateUpdate();
    update.message.forward_origin = {};

    assert.equal(parseTelegramUpdate(update), null);
});

test('Parser rejects unsupported commands', () => {
    assert.equal(
        parseTelegramUpdate(privateUpdate('/reboot')),
        null
    );
});

test('Parser accepts confirmation syntax', () => {
    const challenge = 'A'.repeat(43);

    const result = parseTelegramUpdate(
        privateUpdate(`/confirm 15 ${challenge}`)
    );

    assert.equal(result.command, 'confirm');
    assert.equal(result.recipientId, '15');
    assert.equal(result.challenge, challenge);
});

test('Parser rejects malformed confirmation', () => {
    assert.equal(
        parseTelegramUpdate(
            privateUpdate('/confirm 15 invalid')
        ),
        null
    );
});
