
const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
    getLinkObservation,
    processLinkObservation
} = require(
    '../../../src/modules/monitoring/events/linkEventService'
);

const QUALITY_EVENTS = [
    'link_internet_down',
    'link_packet_loss',
    'link_high_latency'
];

function createLink(overrides = {}) {
    return {
        interfaceId: '1',
        operationalStatus: 'up',
        internetStatus: 'online',
        pathVerified: true,
        packetLoss: 0,
        latencyAvg: 25,
        ...overrides
    };
}

test('Interface operacional indica estado saudável', () => {
    assert.equal(
        getLinkObservation(
            createLink(),
            'link_interface_down'
        ),
        'healthy'
    );
});

test('Interface inoperante indica falha', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                operationalStatus: 'down'
            }),
            'link_interface_down'
        ),
        'failed'
    );
});

test('Interface desabilitada não indica queda', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                operationalStatus: 'disabled'
            }),
            'link_interface_down'
        ),
        'unknown'
    );
});

test('Interface ausente não indica queda', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                operationalStatus: 'missing'
            }),
            'link_interface_down'
        ),
        'unknown'
    );
});

test('Interface desconhecida não indica queda', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                operationalStatus: 'unknown'
            }),
            'link_interface_down'
        ),
        'unknown'
    );
});

test('Caminho não homologado bloqueia eventos de qualidade', () => {
    const link = createLink({
        pathVerified: false,
        internetStatus: 'offline',
        packetLoss: 100
    });

    for (const event of QUALITY_EVENTS) {
        assert.equal(
            getLinkObservation(link, event),
            'unknown'
        );
    }
});

test('Interface inoperante bloqueia eventos de internet', () => {
    const link = createLink({
        operationalStatus: 'down',
        internetStatus: 'offline',
        packetLoss: 100
    });

    for (const event of QUALITY_EVENTS) {
        assert.equal(
            getLinkObservation(link, event),
            'unknown'
        );
    }
});

test('Internet online indica estado saudável', () => {
    assert.equal(
        getLinkObservation(
            createLink(),
            'link_internet_down'
        ),
        'healthy'
    );
});

test('Perda total homologada indica falha de internet', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                internetStatus: 'offline',
                packetLoss: 100,
                latencyAvg: null
            }),
            'link_internet_down'
        ),
        'failed'
    );
});

test('Internet degradada não indica perda total', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                internetStatus: 'degraded',
                packetLoss: 33.33
            }),
            'link_internet_down'
        ),
        'healthy'
    );
});

test('Perda parcial acima do limite indica falha', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                internetStatus: 'degraded',
                packetLoss: 33.33
            }),
            'link_packet_loss'
        ),
        'failed'
    );
});

test('Perda parcial abaixo do limite indica estado saudável', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                internetStatus: 'degraded',
                packetLoss: 10
            }),
            'link_packet_loss'
        ),
        'healthy'
    );
});

test('Perda total não confirma recuperação de perda parcial', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                internetStatus: 'offline',
                packetLoss: 100
            }),
            'link_packet_loss'
        ),
        'unknown'
    );
});

test('Latência elevada indica falha', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                latencyAvg: 180
            }),
            'link_high_latency'
        ),
        'failed'
    );
});

test('Latência baixa indica recuperação', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                latencyAvg: 80
            }),
            'link_high_latency'
        ),
        'healthy'
    );
});

test('Latência na faixa de histerese não confirma transição', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                latencyAvg: 125
            }),
            'link_high_latency'
        ),
        'unknown'
    );
});

test('Latência ausente não indica recuperação', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                latencyAvg: null
            }),
            'link_high_latency'
        ),
        'unknown'
    );
});

test('Perda total não confirma recuperação de latência', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                internetStatus: 'offline',
                packetLoss: 100,
                latencyAvg: null
            }),
            'link_high_latency'
        ),
        'unknown'
    );
});

test('Perda de pacotes inválida não confirma incidente', () => {
    for (const value of [
        null,
        undefined,
        NaN,
        Infinity,
        -1,
        101,
        '33.33'
    ]) {
        const link = createLink({
            internetStatus: 'degraded',
            packetLoss: value
        });

        for (const event of QUALITY_EVENTS) {
            assert.equal(
                getLinkObservation(link, event),
                'unknown'
            );
        }
    }
});

test('Status de internet inconsistente é ignorado', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                internetStatus: 'offline',
                packetLoss: 0
            }),
            'link_internet_down'
        ),
        'unknown'
    );
});

test('Status desconhecido bloqueia eventos de qualidade', () => {
    const link = createLink({
        internetStatus: 'unknown'
    });

    for (const event of QUALITY_EVENTS) {
        assert.equal(
            getLinkObservation(link, event),
            'unknown'
        );
    }
});

test('Aceita limites personalizados de qualidade', () => {
    assert.equal(
        getLinkObservation(
            createLink({
                latencyAvg: 90
            }),
            'link_high_latency',
            {
                latencyThreshold: 80,
                latencyRecoveryThreshold: 60
            }
        ),
        'failed'
    );
});

test('Rejeita limites de qualidade inconsistentes', () => {
    assert.throws(() => {
        getLinkObservation(
            createLink(),
            'link_high_latency',
            {
                latencyThreshold: 100,
                latencyRecoveryThreshold: 150
            }
        );
    });
});

test('Rejeita identificadores inválidos', async () => {
    const database = {
        async connect() {
            assert.fail(
                'Não deveria acessar o banco.'
            );
        }
    };

    await assert.rejects(
        processLinkObservation({
            equipmentId: 'invalid',
            link: createLink()
        }, database),
        /Identificador inválido/
    );

    await assert.rejects(
        processLinkObservation({
            equipmentId: '1',
            link: createLink({
                interfaceId: '0'
            })
        }, database),
        /Identificador inválido/
    );
});

test('Ignora equipamento com monitoramento desabilitado', async () => {
    const calls = [];

    let released = false;

    const database = {
        async connect() {
            return {
                async query(sql) {
                    const command = sql.trim();

                    calls.push(command);

                    return {
                        rowCount: 0,
                        rows: []
                    };
                },

                release() {
                    released = true;
                }
            };
        }
    };

    const result = await processLinkObservation({
        equipmentId: '1',
        link: createLink(),
        observedAt: new Date().toISOString()
    }, database);

    assert.equal(result.skipped, true);
    assert.equal(result.opened.length, 0);
    assert.equal(result.resolved.length, 0);
    assert.equal(calls[0], 'BEGIN');
    assert.equal(calls[2], 'COMMIT');
    assert.equal(released, true);
});

test('Executa rollback em caso de falha no banco', async () => {
    const calls = [];

    let released = false;

    const database = {
        async connect() {
            return {
                async query(sql) {
                    const command = sql.trim();

                    calls.push(command);

                    if (command.startsWith('SELECT')) {
                        throw new Error(
                            'Falha simulada no banco.'
                        );
                    }

                    return {
                        rows: []
                    };
                },

                release() {
                    released = true;
                }
            };
        }
    };

    await assert.rejects(
        processLinkObservation({
            equipmentId: '1',
            link: createLink(),
            observedAt: new Date().toISOString()
        }, database),
        /Falha simulada no banco/
    );

    assert.equal(calls[0], 'BEGIN');
    assert.equal(calls[2], 'ROLLBACK');
    assert.equal(released, true);
});
