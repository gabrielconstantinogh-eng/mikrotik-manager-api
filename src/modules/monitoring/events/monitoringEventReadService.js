const {
    createMonitoringEventReadRepository
} = require('./monitoringEventReadRepository');

const {
    isValidEquipmentId,
    normalizePagination
} = require('../read/monitoringReadService');

const EVENT_TYPES = Object.freeze([
    'equipment_unreachable',
    'equipment_auth_error',
    'equipment_tls_error',
    'equipment_api_error',

    'link_interface_down',
    'link_internet_down',
    'link_packet_loss',
    'link_high_latency',
    'wan_failover',
    'wan_failback',
    'wan_all_links_unavailable',
    'wan_connectivity_restored'
]);

const SEVERITIES = Object.freeze([
    'info',
    'warning',
    'critical'
]);

const STATUSES = Object.freeze([
    'all',
    'open',
    'resolved'
]);

function invalidQuery(message) {
    const error = new Error(message);

    error.code = 'INVALID_EVENT_QUERY';

    return error;
}

function parseTimestamp(value) {
    if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/
            .test(value)
    ) {
        throw invalidQuery(
            'Timestamp UTC inválido.'
        );
    }

    const date = new Date(value);

    if (!Number.isFinite(date.getTime())) {
        throw invalidQuery(
            'Timestamp inválido.'
        );
    }

    const canonical = value.includes('.')
        ? value
        : value.replace('Z', '.000Z');

    if (date.toISOString() !== canonical) {
        throw invalidQuery(
            'Data ou horário inválido.'
        );
    }

    return date;
}

function normalizeEventQuery(query = {}) {
    const pagination =
        normalizePagination(query);

    const equipmentId =
        query.equipment_id ?? null;

    const interfaceId =
        query.interface_id ?? null;

    const status = query.status ?? 'all';

    const severity =
        query.severity ?? null;

    const eventType =
        query.event_type ?? null;

    if (
        equipmentId !== null &&
        !isValidEquipmentId(equipmentId)
    ) {
        throw invalidQuery(
            'ID do equipamento inválido.'
        );
    }

    if (
        interfaceId !== null &&
        (
            equipmentId === null ||
            !isValidEquipmentId(interfaceId)
        )
    ) {
        throw invalidQuery(
            'Informe equipamento e interface válidos.'
        );
    }

    if (!STATUSES.includes(status)) {
        throw invalidQuery(
            'Estado do incidente inválido.'
        );
    }

    if (
        severity !== null &&
        !SEVERITIES.includes(severity)
    ) {
        throw invalidQuery(
            'Severidade inválida.'
        );
    }

    if (
        eventType !== null &&
        !EVENT_TYPES.includes(eventType)
    ) {
        throw invalidQuery(
            'Tipo de incidente inválido.'
        );
    }

    const hasFrom = query.from !== undefined;
    const hasTo = query.to !== undefined;

    if (hasFrom !== hasTo) {
        throw invalidQuery(
            'Informe início e fim do período.'
        );
    }

    let from = null;
    let to = null;

    if (hasFrom) {
        const start =
            parseTimestamp(query.from);

        const end =
            parseTimestamp(query.to);

        if (
            start.getTime() >= end.getTime() ||
            end.getTime() - start.getTime() >
                365 * 86400000
        ) {
            throw invalidQuery(
                'Intervalo temporal inválido.'
            );
        }

        from = start.toISOString();
        to = end.toISOString();
    }

    return {
        equipmentId,
        interfaceId,
        status,
        severity,
        eventType,
        from,
        to,

        ...pagination
    };
}

function normalizeEvent(event, asOf) {
    const open = event.resolved_at == null;

    const startedMs =
        new Date(event.started_at).getTime();

    const endedMs = new Date(
        open ? asOf : event.resolved_at
    ).getTime();

    const elapsed = endedMs - startedMs;

    const durationSeconds =
        Number.isFinite(elapsed) &&
        elapsed >= 0

            ? Math.floor(elapsed / 1000)
            : null;

    return {
        ...event,

        status: open
            ? 'open'
            : 'resolved',

        duration_seconds:
            durationSeconds
    };
}

function createMonitoringEventReadService(
    repository =
        createMonitoringEventReadRepository()
) {
    async function getEvents(query = {}) {
        const options =
            normalizeEventQuery(query);

        const result =
            await repository.listEvents(options);

        return {
            as_of: result.as_of,

            summary: result.summary,

            filters: {
                equipment_id:
                    options.equipmentId,

                interface_id:
                    options.interfaceId,

                status: options.status,
                severity: options.severity,

                event_type:
                    options.eventType,

                from: options.from,
                to: options.to
            },

            pagination: {
                limit: options.limit,
                offset: options.offset,

                total:
                    result.summary.total,

                has_more:
                    options.offset +
                    result.items.length <
                    result.summary.total
            },

            items: result.items.map(
                event => normalizeEvent(
                    event,
                    result.as_of
                )
            )
        };
    }

    return {
        getEvents
    };
}

module.exports = {
    EVENT_TYPES,
    normalizeEventQuery,
    normalizeEvent,
    createMonitoringEventReadService
};