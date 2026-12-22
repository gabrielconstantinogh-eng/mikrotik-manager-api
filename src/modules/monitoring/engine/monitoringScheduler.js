const pool = require('../../../config/database');

const {
    listEnabledEquipments
} = require('../configuration/monitoringRepository');

const {
    collectResources
} = require('../collectors/resourceCollector');

const {
    collectInterfaces
} = require('../collectors/interfaceCollector');

const {
    collectLinks
} = require('../collectors/linkCollector');

const {
    processEquipmentObservation
} = require('../events/equipmentEventService');

const {
    processLinkObservation
} = require('../events/linkEventService');

const {
    collectWireGuard
} = require('../collectors/wireguardCollector');

const {
    isFreshObservation
} = require('../utils/observationFreshness');

const {
    acquireMonitoringLock
} = require('./monitoringLockService');

const {
    equipmentLockKey
} = require('../configuration/monitoringConfigGuard');

const { saveWanDiagnostic } = require('../network/wanStateRepository');

const { probeAvailability } = require('./availabilityProbe');

const { readEngineConfig, nextAnchor } = require('./engineConfig');
const AVAILABILITY_INTERVAL_MS = 10000;

class MonitoringScheduler {
    constructor(dependencies = {}, config = readEngineConfig()) {
        this.config = config;
        this.dependencies = {
            pool,
            acquireMonitoringLock,
            listEnabledEquipments,
            probeAvailability,
            collectResources,
            collectInterfaces,
            collectLinks,
            collectWireGuard,
            processEquipmentObservation,
            processLinkObservation,
            saveWanDiagnostic,
            ...dependencies
        };

        this.running = false;
        this.timer = null;
        this.currentTick = null;

        this.schedules = new Map();
        this.inFlight = new Map();
        this.lastDispatch = new Map();
    }

    log(message) {
        console.log(
            `[${new Date().toISOString()}] [MONITOR] ${message}`
        );
    }

    logError(message) {
        console.error(
            `[${new Date().toISOString()}] [MONITOR] ${message}`
        );
    }

    classifyError(error) {
        const code = error.code ?? '';

        if (code === 'AUTH_ERROR') {
            return 'auth_error';
        }

        const tlsCodes = [
            'CERT_HAS_EXPIRED',
            'CERT_NOT_YET_VALID',
            'DEPTH_ZERO_SELF_SIGNED_CERT',
            'SELF_SIGNED_CERT_IN_CHAIN',
            'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
            'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
            'ERR_TLS_CERT_ALTNAME_INVALID'
        ];

        if (
            tlsCodes.includes(code) ||
            code.startsWith('ERR_TLS_') ||
            code.startsWith('ERR_SSL_')
        ) {
            return 'tls_error';
        }

        const connectionCodes = [
            'TIMEOUT',
            'ETIMEDOUT',
            'ECONNREFUSED',
            'ECONNRESET',
            'EHOSTUNREACH',
            'ENETUNREACH',
            'ENETDOWN',
            'EHOSTDOWN',
            'CONNECTION_ERROR'
        ];

        if (connectionCodes.includes(code)) {
            return 'offline';
        }

        return 'api_error';
    }

    async processEquipmentEvents(
        equipment,
        status,
        observedAt,
        errorCode = null
    ) {
        try {
            const maxGapMs = Math.max(
                120000,
                Math.min(
                    Number(equipment.resource_interval_seconds),
                    Number(equipment.interface_interval_seconds)
                ) * 3000
            );

            const result = await this.dependencies.processEquipmentObservation({
                equipmentId: String(equipment.equipment_id),
                status,
                observedAt,
                errorCode,
                maxGapMs
            });

            for (const event of result.opened) {
                this.log(
                    `${equipment.name} | INCIDENTE ABERTO | ` +
                    `Tipo: ${event.event_type} | ` +
                    `ID: ${event.id}`
                );
            }

            for (const event of result.resolved) {
                const durationSeconds = Math.max(
                    0,
                    Math.round(
                        (
                            new Date(event.resolved_at).getTime() -
                            new Date(event.started_at).getTime()
                        ) / 1000
                    )
                );

                this.log(
                    `${equipment.name} | INCIDENTE ENCERRADO | ` +
                    `Tipo: ${event.event_type} | ` +
                    `ID: ${event.id} | ` +
                    `Duração: ${durationSeconds}s`
                );
            }

            return !result.skipped;

        } catch (error) {
            this.logError(
                `${equipment.name} | Falha no processamento de eventos | ` +
                `${error.code ?? 'EVENT_PROCESSING_ERROR'}`
            );

            return false;
        }
    }


    async processLinkEvents(
        equipment,
        links = [],
        observedAt = new Date().toISOString()
    ) {
        const equipmentId = String(
            equipment.equipment_id
        );

        try {
            const interfaces = await this.dependencies.pool.query(`
                SELECT
                    i.id,
                    i.name,
                    i.last_seen_at
                FROM monitoring_interfaces i
                JOIN monitoring_settings s
                    ON s.equipment_id = i.equipment_id
                WHERE i.equipment_id = $1
                  AND s.enabled = TRUE
                  AND i.classification IN (
                      'wan_primary',
                      'wan_secondary'
                  )
            `, [equipmentId]);

            const observations = new Map(
                links.map(link => [
                    String(link.interfaceId),
                    link
                ])
            );

            const maxGapMs = Math.max(
                120000,
                Number(
                    equipment.link_interval_seconds
                ) * 3000
            );

            const maxAgeMs = Math.max(
                30000,
                Number(
                    equipment.link_interval_seconds
                ) * 2000
            );

            for (const wan of interfaces.rows) {
                try {
                    const link = observations.get(
                        String(wan.id)
                    );

                    const fresh = isFreshObservation(
                        link?.interfaceObservedAt,
                        new Date(observedAt).getTime(),
                        maxAgeMs
                    );

                    // Sem observação recente, não
                    // confirma falha nem recuperação.
                    const observation = fresh
                        ? link
                        : {
                            interfaceId: wan.id,
                            operationalStatus: 'unknown',
                            internetStatus: 'unknown',
                            pathVerified: false,
                            packetLoss: null,
                            latencyAvg: null
                        };

                    const result =
                        await this.dependencies.processLinkObservation({
                            equipmentId,
                            link: observation,
                            observedAt: fresh
                                ? link.interfaceObservedAt
                                : observedAt,
                            options: {
                                maxGapMs
                            }
                        });

                    for (const event of result.opened) {
                        this.log(
                            `${equipment.name} | ` +
                            `${wan.name} | ` +
                            `INCIDENTE WAN ABERTO | ` +
                            `Tipo: ${event.event_type} | ` +
                            `ID: ${event.id}`
                        );
                    }

                    for (const event of result.resolved) {
                        const durationSeconds = Math.max(
                            0,
                            Math.round(
                                (
                                    new Date(
                                        event.resolved_at
                                    ).getTime() -
                                    new Date(
                                        event.started_at
                                    ).getTime()
                                ) / 1000
                            )
                        );

                        this.log(
                            `${equipment.name} | ` +
                            `${wan.name} | ` +
                            `INCIDENTE WAN ENCERRADO | ` +
                            `Tipo: ${event.event_type} | ` +
                            `ID: ${event.id} | ` +
                            `Duração: ${durationSeconds}s`
                        );
                    }

                } catch (error) {
                    this.logError(
                        `${equipment.name} | ` +
                        `${wan.name} | ` +
                        `Falha nos eventos WAN | ` +
                        `${error.code ?? 'LINK_EVENT_ERROR'}`
                    );
                }
            }

        } catch (error) {
            this.logError(
                `${equipment.name} | ` +
                `Falha no processamento de eventos WAN | ` +
                `${error.code ?? 'LINK_EVENT_ERROR'}`
            );
        }
    }

    async persistWanDiagnostic(equipment, result = null) {
        if (this.config.wanDiagnostics !== true) return;
        try {
            const now = new Date().toISOString();
            // A missing/stale collection invalidates prior evidence, never reports an outage.
            const fresh = result && isFreshObservation(result.collectedAt, Date.parse(now),
                Math.max(30000, Number(equipment.link_interval_seconds) * 2000));
            await this.dependencies.saveWanDiagnostic(this.dependencies.pool, {
                equipmentId: String(equipment.equipment_id),
                observedAt: fresh ? result.collectedAt : now,
                mainRouteEvidence: fresh && result.mainRouteEvidence
                    ? result.mainRouteEvidence : {status:'unknown',interfaceId:null,reason:'collection_unavailable'},
                probePolicy: fresh && result.probePolicy
                    ? result.probePolicy : {status:'unknown',reason:'collection_unavailable',pathVerified:false}
            });
        } catch(error) {
            this.logError(`${equipment.name} | Diagnóstico WAN: ${error.code ?? 'WAN_DIAGNOSTIC_ERROR'}`);
        }
    }

    getSchedule(equipmentId) {
        const id = String(equipmentId);

        if (!this.schedules.has(id)) {
            this.schedules.set(id, {
                availability: 0,
                resources: 0,
                interfaces: 0,
                links: 0,
                wireguard: 0
            });
        }

        return this.schedules.get(id);
    }

    async monitorEquipment(equipment) {
        const id = String(equipment.equipment_id);
        const schedule = this.getSchedule(id);

        const now = Date.now();

        const resourceInterval =
            equipment.resource_interval_seconds * 1000;

        const interfaceInterval =
            equipment.interface_interval_seconds * 1000;

        const availabilityDue = now - schedule.availability >= AVAILABILITY_INTERVAL_MS;

        const resourceDue =
            now - schedule.resources >= resourceInterval;

        const interfaceDue =
            now - schedule.interfaces >= interfaceInterval;

        const linksDue =
            Date.now() - schedule.links >=
            Number(equipment.link_interval_seconds) * 1000;

        
        const wireguardInterval =
            Number(equipment.wireguard_interval_seconds) * 1000;

        const wireguardDue = now - schedule.wireguard >= wireguardInterval;

            if (
                !availabilityDue &&
                !resourceDue &&
                !interfaceDue &&
                !linksDue &&
                !wireguardDue
                ) {
            return;
            }

        let failure = null;
        let successful = false;
        let statusPersisted = true;

        // Se recursos ou interfaces já estão previstos, a observação REST
        // dessas coletas substitui a consulta de identidade.
        // Quando não estão, verificar disponibilidade antes de WAN/WG.
        if (availabilityDue && !resourceDue && !interfaceDue && this.running) {
            try {
                const observation = await this.dependencies.probeAvailability(id);
                if (!observation) return;
                failure = observation.error;
                successful = !failure;
            } catch (error) {
                // Erros locais (credenciais, banco, configuração) não
                // são evidência de indisponibilidade do roteador.
                this.logError(`${equipment.name} | Disponibilidade: ${error.code ?? 'INTERNAL_ERROR'}`);
                return;
            } finally {
                schedule.availability = Date.now();
            }
        }

        if (resourceDue && this.running) {
            const started = Date.now();
            try {
                const result = await this.dependencies.collectResources(id);

                successful = true;

                this.log(
                    `${equipment.name} | Recursos: ` +
                    `${result.metricsStored} métricas | ` +
                    `CPU: ${result.resources.cpuLoad ?? 'N/D'}% | ` +
                    `RAM: ${result.resources.memoryUsage ?? 'N/D'}%`
                );

            } catch (error) {
                failure = error;

                this.logError(
                    `${equipment.name} | Recursos: ` +
                    `${error.code ?? 'COLLECTION_ERROR'}`
                );

            } finally {
                schedule.resources = nextAnchor(started, Date.now(), resourceInterval, this.config.startCadence);
            }
        }

        if (interfaceDue && this.running) {
            // Evita uma segunda tentativa imediata quando
            // a comunicação com o equipamento já falhou.

            if (
                failure &&
                [
                    'offline',
                    'auth_error',
                    'tls_error'
                ].includes(this.classifyError(failure))
            ) {
                schedule.interfaces = Date.now();

            } else {
                const started = Date.now();
                try {
                    const result = await this.dependencies.collectInterfaces(id);

                    successful = true;

                    this.log(
                        `${equipment.name} | Interfaces: ` +
                        `${result.discovered} descobertas | ` +
                        `${result.running} running`
                    );

                } catch (error) {
                    failure = error;

                    this.logError(
                        `${equipment.name} | Interfaces: ` +
                        `${error.code ?? 'COLLECTION_ERROR'}`
                    );

                } finally {
                    schedule.interfaces = nextAnchor(started, Date.now(), interfaceInterval, this.config.startCadence);
                }
            }
        }
        
        // Uma observação por passagem: identidade ou coletores REST.
        // Não duplicar confirmações de incidentes com a mesma coleta.

        if (failure || successful) {
            schedule.availability = Date.now();
            const status = failure
                ? this.classifyError(failure)
                : 'online';

            const errorCode = failure
                ? failure.code ?? 'COLLECTION_ERROR'
                : null;

            const observedAt = new Date().toISOString();

            statusPersisted =
                await this.processEquipmentEvents(
                    equipment,
                    status,
                    observedAt,
                    errorCode
                );

            if (statusPersisted && status !== equipment.status) {
                this.log(`${equipment.name} | Disponibilidade: ${equipment.status ?? 'unknown'} -> ${status}`);
            }

            // Recuperação identificada sem uma coleta de hardware nesta
            // passagem: antecipar recursos e evitar esperar sondagens WAN.
            // Mantém o lock por equipamento e o limite global de workers.
            if (statusPersisted && status === 'online' &&
                equipment.status === 'offline' && !resourceDue) {
                schedule.resources = 0;
                this.log(`${equipment.name} | Recuperação: coleta de recursos antecipada`);
                return;
            }
        }


        if (linksDue && this.running) {
            const started = Date.now();
            let linkObservations = [];
            let wanDiagnostic = null;

            try {
                const statusResult = await this.dependencies.pool.query(`
                    SELECT
                        status,
                        last_success_at
                    FROM monitoring_settings
                    WHERE equipment_id = $1
                      AND enabled = TRUE
                `, [id]);

                const settings = statusResult.rows[0];

                
                const maxStatusAgeMs = Math.max(
                    30000,
                    Math.min(
                    resourceInterval,
                    interfaceInterval
                    ) * 3
                );

                const statusAgeMs =
                    Date.now() -
                    new Date(
                        settings?.last_success_at ?? NaN
                    ).getTime();

                const statusFresh =
                    Number.isFinite(statusAgeMs) &&
                    statusAgeMs >= 0 &&
                    statusAgeMs <= maxStatusAgeMs;

                if (
                    !failure &&
                    statusPersisted &&
                    settings?.status === 'online' &&
                    statusFresh
                ) {
                    const result = this.config.wanDiagnostics === true
                        ? await this.dependencies.collectLinks(id, {policyDiagnostics:true})
                        : await this.dependencies.collectLinks(id);
                    wanDiagnostic = result;

                    linkObservations = result.links;

                    this.log(
                        `${equipment.name} | Links: ` +
                        `${result.discovered} descobertos | ` +
                        `${result.probesExecuted} sondagens | ` +
                        `${result.trafficMetricsStored} ` +
                        `métricas de tráfego | ` +
                        `${result.probeMetricsStored} ` +
                        `métricas de sondagem`
                    );

                } else {
                    this.log(
                        `${equipment.name} | ` +
                        `Coleta de links ignorada | ` +
                        `Status: ${settings?.status ?? 'unknown'} | ` +
                        `Observação recente: ${statusFresh}`
                    );
                }

            } catch (error) {
                this.logError(
                    `${equipment.name} | ` +
                    `Falha na coleta de links | ` +
                    `${error.code ?? 'LINK_COLLECTOR_ERROR'}`
                );

            } finally {
                await this.persistWanDiagnostic(equipment, wanDiagnostic);
                await this.processLinkEvents(
                    equipment,
                    linkObservations
                );

                schedule.links = nextAnchor(started, Date.now(), Number(equipment.link_interval_seconds) * 1000, this.config.startCadence);
            }

        } else if (failure && this.running) {
            // Interrompe confirmações pendentes mesmo
            // quando a coleta WAN ainda não está agendada.

            await this.persistWanDiagnostic(equipment);
            await this.processLinkEvents(
                equipment,
                []
            );
        }

        if (wireguardDue && this.running) {
            const started = Date.now();
            try {
                const statusResult = await this.dependencies.pool.query(`
                    SELECT
                        status,
                        last_success_at
                    FROM monitoring_settings
                    WHERE equipment_id = $1
                      AND enabled = TRUE
                `, [id]);

                const settings = statusResult.rows[0];

                const statusAgeMs =
                    Date.now() -
                    new Date(
                        settings?.last_success_at ?? NaN
                    ).getTime();

                const maxStatusAgeMs = Math.max(
                    30000,
                    Math.min(
                        resourceInterval,
                        interfaceInterval
                    ) * 3
                );

                const statusFresh =
                    Number.isFinite(statusAgeMs) &&
                    statusAgeMs >= 0 &&
                    statusAgeMs <= maxStatusAgeMs;

                if (
                    !failure &&
                    statusPersisted &&
                    settings?.status === 'online' &&
                    statusFresh
                ) {
                    const result = await this.dependencies.collectWireGuard(id);

                    if (!result.skipped) {
                        this.log(
                            `${equipment.name} | WireGuard: ` +
                            `${result.discovered} peers | ` +
                            `${result.active} ativos | ` +
                            `${result.stale} stale | ` +
                            `${result.disabled} desabilitados | ` +
                            `${result.unknown} desconhecidos | ` +
                            `${result.metricsStored} métricas`
                        );
                    } else {
                        this.log(
                            `${equipment.name} | ` +
                            `Coleta WireGuard ignorada | ` +
                            `${result.reason ?? 'unknown'}`
                        );
                    }

                } else {
                    this.log(
                        `${equipment.name} | ` +
                        `Coleta WireGuard ignorada | ` +
                        `Status: ${settings?.status ?? 'unknown'} | ` +
                        `Observação recente: ${statusFresh}`
                    );
                }

            } catch (error) {
                this.logError(
                    `${equipment.name} | ` +
                    `Falha na coleta WireGuard | ` +
                    `${error.code ?? 'COLLECTION_ERROR'}`
                );

            } finally {
                schedule.wireguard = nextAnchor(started, Date.now(), wireguardInterval, this.config.startCadence);
            }
        }
    }

    async monitorEquipmentWithLock(equipment) {
        const id = String(equipment.equipment_id);

        const lock =
            await this.dependencies.acquireMonitoringLock(
                this.dependencies.pool,

                () => {
                    this.logError(
                        'Lock de equipamento perdido.'
                    );

                    process.exit(1);
                },

                equipmentLockKey(id)
            );

        if (!lock) {
            return;
        }

        try {
            if (!this.running) {
                return;
            }

            const rows =
                await this.dependencies.listEnabledEquipments(id);

            const current = rows[0];

            if (!current || !this.running) {
                return;
            }

            if (
                current.status === 'unknown' &&
                current.last_check_at === null
            ) {
                this.schedules.delete(id);
            }

            await this.monitorEquipment(current);

        } finally {
            await lock.release();
        }
    }

    hasDueWork(equipment, now = Date.now()) {
        const schedule = this.getSchedule(equipment.equipment_id);
        return (
            (equipment.status === 'unknown' && equipment.last_check_at === null) ||
            now - schedule.availability >= AVAILABILITY_INTERVAL_MS ||
            now - schedule.resources >= Number(equipment.resource_interval_seconds) * 1000 ||
            now - schedule.interfaces >= Number(equipment.interface_interval_seconds) * 1000 ||
            now - schedule.links >= Number(equipment.link_interval_seconds) * 1000 ||
            now - schedule.wireguard >= Number(equipment.wireguard_interval_seconds) * 1000
        );
    }

    async tick() {
        const equipments = await this.dependencies.listEnabledEquipments();
        if (!this.running) return;

        const activeIds = new Set(equipments.map(item => String(item.equipment_id)));
        for (const id of this.schedules.keys()) {
            if (!activeIds.has(id) && !this.inFlight.has(id)) {
                this.schedules.delete(id);
                this.lastDispatch.delete(id);
            }
        }

        const now = Date.now();
        const candidates = equipments.filter(item => {
            const id = String(item.equipment_id);
            return !this.inFlight.has(id) && this.hasDueWork(item, now);
        }).sort((a, b) =>
            (this.lastDispatch.get(String(a.equipment_id)) ?? 0) -
            (this.lastDispatch.get(String(b.equipment_id)) ?? 0)
        );

        // A fila é reavaliada sem aguardar os equipamentos lentos.
        // A exclusividade por equipamento continua; o limite global
        // é validado em relação ao tamanho do pool.
        for (const equipment of candidates) {
            if (!this.running || this.inFlight.size >= this.config.workers) break;
            const id = String(equipment.equipment_id);
            this.lastDispatch.set(id, now);
            const work = Promise.resolve()
                .then(() => this.monitorEquipmentWithLock(equipment))
                .catch(error => this.logError(
                    `${equipment.name} | Scheduler: ${error.code ?? 'INTERNAL_ERROR'}`
                ))
                .finally(() => this.inFlight.delete(id));
            this.inFlight.set(id, work);
        }
    }

    async runTick() {
        if (!this.running) {
            return;
        }

        this.currentTick = this.tick();

        try {
            await this.currentTick;

        } catch (error) {
            this.logError(
                `Falha no ciclo: ` +
                `${error.code ?? 'INTERNAL_ERROR'}`
            );

        } finally {
            this.currentTick = null;

            if (this.running) {
                this.timer = setTimeout(
                    () => this.runTick(),
                    this.config.tickMs
                );
            }
        }
    }

    start() {
        if (this.running) {
            return;
        }

        this.running = true;

        this.log('Monitoring Scheduler iniciado.');
        this.log(`Disponibilidade: alvo de 10s; despacho a cada ${this.config.tickMs}ms.`);

        this.log(
            `Concorrência máxima: ` +
            `${this.config.workers} equipamentos.`
        );

        this.runTick();
    }

    async stop() {
        this.running = false;

        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }

        if (this.currentTick) {
            await this.currentTick.catch(() => {});
        }

        await Promise.allSettled([...this.inFlight.values()]);
        this.log('Monitoring Scheduler encerrado.');
    }
}

module.exports = MonitoringScheduler;