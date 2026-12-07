const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
    parseRouterOSTime,
    parsePingResponse,
    probeLink
} = require(
    '../../../src/modules/monitoring/network/linkProbeService'
);

const LINK_CONFIG = {
    interfaceName: 'ether1',
    sourceAddress: '192.168.15.200'
};

// ==========================================
// Helpers para simular o RouterOS
// ==========================================

function createPingResponse(
    received = 3,
    latency = '5ms'
) {
    const response = {
        sent: '3',
        received: String(received),
        'packet-loss': String(
            ((3 - received) / 3) * 100
        )
    };

    if (received > 0) {
        response['avg-rtt'] = latency;
        response['min-rtt'] = latency;
        response['max-rtt'] = latency;
    }

    return [response];
}

function createMockClient(responses) {
    const calls = [];

    return {
        calls,

        async ping(options) {
            calls.push(options);

            const response =
                responses[options.address];

            if (response instanceof Error) {
                throw response;
            }

            if (response === undefined) {
                throw new Error(
                    'Destino não configurado no mock.'
                );
            }

            return response;
        }
    };
}

function createRestError(code) {
    const error = new Error(
        'Falha REST simulada.'
    );

    error.code = code;

    return error;
}

// ==========================================
// Conversão de unidades de tempo
// ==========================================

test('Converte milissegundos corretamente', () => {
    assert.equal(
        parseRouterOSTime('5ms'),
        5
    );
});

test('Converte milissegundos e microssegundos', () => {
    assert.equal(
        parseRouterOSTime('6ms173us'),
        6.173
    );
});

test('Converte segundos e milissegundos', () => {
    assert.equal(
        parseRouterOSTime('1s250ms'),
        1250
    );
});

test('Converte microssegundos e nanossegundos', () => {
    assert.equal(
        parseRouterOSTime('500us250ns'),
        0.50025
    );
});

test('Rejeita formatos de tempo inválidos', () => {
    for (const value of [
        null,
        undefined,
        '',
        'invalid',
        '5msabc',
        '-5ms'
    ]) {
        assert.equal(
            parseRouterOSTime(value),
            null
        );
    }
});

// ==========================================
// Interpretação das respostas do RouterOS
// ==========================================

test('Interpreta resposta com todos os pacotes', () => {
    const result = parsePingResponse(
        createPingResponse(3, '5ms')
    );

    assert.equal(result.sent, 3);
    assert.equal(result.received, 3);
    assert.equal(result.packetLoss, 0);
    assert.equal(result.latencyAvg, 5);
});

test('Interpreta resposta com perda parcial', () => {
    const result = parsePingResponse(
        createPingResponse(2, '7ms')
    );

    assert.equal(result.sent, 3);
    assert.equal(result.received, 2);
    assert.equal(result.packetLoss, 33.33);
    assert.equal(result.latencyAvg, 7);
});

test('Interpreta perda total sem latência', () => {
    const result = parsePingResponse(
        createPingResponse(0)
    );

    assert.equal(result.sent, 3);
    assert.equal(result.received, 0);
    assert.equal(result.packetLoss, 100);

    assert.equal(result.latencyAvg, null);
    assert.equal(result.latencyMin, null);
    assert.equal(result.latencyMax, null);
});

test('Utiliza os contadores acumulados finais', () => {
    const response = [
        {
            sent: '1',
            received: '1',
            'avg-rtt': '4ms'
        },
        {
            sent: '2',
            received: '2',
            'avg-rtt': '5ms'
        },
        {
            sent: '3',
            received: '3',
            'avg-rtt': '6ms'
        }
    ];

    const result = parsePingResponse(response);

    assert.equal(result.sent, 3);
    assert.equal(result.received, 3);
    assert.equal(result.latencyAvg, 6);
});

test('Rejeita respostas vazias ou inválidas', () => {
    for (const response of [
        null,
        undefined,
        {},
        []
    ]) {
        assert.throws(() => {
            parsePingResponse(response);
        });
    }
});

test('Rejeita contadores inconsistentes', () => {
    const responses = [
        [{ sent: '3', received: '4' }],
        [{ sent: '3', received: '-1' }],
        [{ sent: '2', received: '2' }],
        [{ sent: '3', received: 'abc' }],
        [{ sent: '3' }],
        [{ received: '3' }]
    ];

    for (const response of responses) {
        assert.throws(() => {
            parsePingResponse(response);
        });
    }
});

test('Rejeita latência média inválida', () => {
    assert.throws(() => {
        parsePingResponse(
            createPingResponse(3, 'invalid')
        );
    });
});

// ==========================================
// Sondagem integrada dos links
// ==========================================

test('Classifica link com sucesso total como online', async () => {
    const client = createMockClient({
        '8.8.8.8': createPingResponse(3, '5ms'),
        '1.1.1.1': createPingResponse(3, '7ms')
    });

    const result = await probeLink(
        client,
        LINK_CONFIG
    );

    assert.equal(result.probeStatus, 'online');
    assert.equal(result.sent, 6);
    assert.equal(result.received, 6);
    assert.equal(result.packetLoss, 0);
    assert.equal(result.latencyAvg, 6);
});

test('Classifica perda parcial como degraded', async () => {
    const client = createMockClient({
        '8.8.8.8': createPingResponse(3, '5ms'),
        '1.1.1.1': createPingResponse(1, '9ms')
    });

    const result = await probeLink(
        client,
        LINK_CONFIG
    );

    assert.equal(result.probeStatus, 'degraded');
    assert.equal(result.sent, 6);
    assert.equal(result.received, 4);
    assert.equal(result.packetLoss, 33.33);
    assert.equal(result.latencyAvg, 6);
});

test('Classifica falha de um destino como degraded', async () => {
    const client = createMockClient({
        '8.8.8.8': createPingResponse(3, '5ms'),
        '1.1.1.1': createPingResponse(0)
    });

    const result = await probeLink(
        client,
        LINK_CONFIG
    );

    assert.equal(result.probeStatus, 'degraded');
    assert.equal(result.received, 3);
    assert.equal(result.packetLoss, 50);
    assert.equal(result.latencyAvg, 5);
});

test('Classifica perda total como offline', async () => {
    const client = createMockClient({
        '8.8.8.8': createPingResponse(0),
        '1.1.1.1': createPingResponse(0)
    });

    const result = await probeLink(
        client,
        LINK_CONFIG
    );

    assert.equal(result.probeStatus, 'offline');
    assert.equal(result.sent, 6);
    assert.equal(result.received, 0);
    assert.equal(result.packetLoss, 100);
    assert.equal(result.latencyAvg, null);
});

test('Classifica falha REST parcial como unknown', async () => {
    const client = createMockClient({
        '8.8.8.8': createPingResponse(3),
        '1.1.1.1': createRestError('TIMEOUT')
    });

    const result = await probeLink(
        client,
        LINK_CONFIG
    );

    assert.equal(result.probeStatus, 'unknown');
    assert.equal(result.probes[1].success, false);
    assert.equal(result.probes[1].error, 'TIMEOUT');
});

test('Classifica falha REST total como unknown', async () => {
    const client = createMockClient({
        '8.8.8.8': createRestError('TIMEOUT'),
        '1.1.1.1': createRestError('ECONNREFUSED')
    });

    const result = await probeLink(
        client,
        LINK_CONFIG
    );

    assert.equal(result.probeStatus, 'unknown');
    assert.equal(result.sent, 0);
    assert.equal(result.received, 0);
    assert.equal(result.packetLoss, null);
    assert.equal(result.latencyAvg, null);
});

test('Não confunde erro TLS com queda do link', async () => {
    const client = createMockClient({
        '8.8.8.8': createRestError(
            'CERT_HAS_EXPIRED'
        ),
        '1.1.1.1': createRestError(
            'CERT_HAS_EXPIRED'
        )
    });

    const result = await probeLink(
        client,
        LINK_CONFIG
    );

    assert.equal(result.probeStatus, 'unknown');
    assert.equal(result.packetLoss, null);
});

test('Não confunde erro de autenticação com queda', async () => {
    const client = createMockClient({
        '8.8.8.8': createRestError('AUTH_ERROR'),
        '1.1.1.1': createRestError('AUTH_ERROR')
    });

    const result = await probeLink(
        client,
        LINK_CONFIG
    );

    assert.equal(result.probeStatus, 'unknown');
    assert.equal(result.packetLoss, null);
});

test('Classifica resposta inválida como unknown', async () => {
    const client = createMockClient({
        '8.8.8.8': [],
        '1.1.1.1': createPingResponse(3)
    });

    const result = await probeLink(
        client,
        LINK_CONFIG
    );

    assert.equal(result.probeStatus, 'unknown');
    assert.equal(result.probes[0].success, false);
});

test('Encaminha interface e endereço de origem', async () => {
    const client = createMockClient({
        '8.8.8.8': createPingResponse(3),
        '1.1.1.1': createPingResponse(3)
    });

    await probeLink(client, LINK_CONFIG);

    assert.equal(client.calls.length, 2);

    assert.deepEqual(client.calls[0], {
        address: '8.8.8.8',
        ...LINK_CONFIG
    });

    assert.deepEqual(client.calls[1], {
        address: '1.1.1.1',
        ...LINK_CONFIG
    });


    test('Rejeita contadores nulos, vazios ou booleanos', () => {
        for (const value of [
            null,
            undefined,
            '',
            ' ',
            false,
            true,
            [],
            {},
            '0x0'
        ]) {
            assert.throws(() => {
                parsePingResponse([
                    {
                        sent: '3',
                        received: value
                    }
                ]);
            });
        }
    });    

});
