
'use strict';

function parseTelegramUpdate(update) {
    if (
        !Number.isSafeInteger(update?.update_id) ||
        update.update_id < 0
    ) {
        return null;
    }

    const message = update.message;

    if (
        !message ||
        message.chat?.type !== 'private' ||
        message.from?.is_bot !== false ||
        message.forward_origin ||
        !Number.isSafeInteger(message.chat.id) ||
        message.chat.id <= 0 ||
        message.from.id !== message.chat.id ||
        typeof message.text !== 'string'
    ) {
        return null;
    }

    const text = message.text.trim();

    const base = {
        updateId: update.update_id,
        chatId: String(message.chat.id)
    };

    if (text === '/start') {
        return Object.freeze({
            ...base,
            command: 'start'
        });
    }

    const verification = text.match(
        /^\/confirm ([1-9][0-9]{0,18}) ([A-Za-z0-9_-]{43})$/
    );

    if (
        verification &&
        BigInt(verification[1]) <= 9223372036854775807n
    ) {
        return Object.freeze({
            ...base,
            command: 'confirm',
            recipientId: verification[1],
            challenge: verification[2]
        });
    }

    return null;
}

module.exports = {
    parseTelegramUpdate
};
