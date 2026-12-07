const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
    parseBoolean,
    parseCounter,
    parsePort,
    parseDuration,
    parseAllowedAddresses,
    isValidPublicKey,
    classifyPeer,
    normalizePeer,
    calculateRate
} = require(
    '../../../src/modules/monitoring/collectors/wireguardCollector'
);

const PUBLIC_KEY = Buffer.alloc(
    32, 1
).toString('base64');

function createPeer(overrides = {}) {
    return {
        '.id': '*1',
        interface: 'wg-ubuntu',
        'public-key': PUBLIC_KEY,
        name: 'VPS Ubuntu',
        comment: 'Hub WireGuard',
        disabled: 'false',
        'allowed-address': '10.10.0.0/24',
        'endpoint-address': 'vpn.example.com',
        'endpoint-port': '51820',
        'current-endpoint-address': '192.0.2.10',
        'current-endpoint-port': '51820',
        'persistent-keepalive': '25s',
        'last-handshake': '42s',
        rx: '100000',
        tx: '200000',
        ...overrides
    };
}

test('Interpreta booleanos do RouterOS', () => {
    assert.equal(parseBoolean('true'), true);
    assert.equal(parseBoolean('false'), false);
    assert.equal(parseBoolean(true), true);
    assert.equal(parseBoolean(false), false);
});

test('Rejeita booleanos desconhecidos', () => {
    for (const value of [
        null, undefined, '', 'yes', 0, 1
    ]) {
        assert.equal(parseBoolean(value), null);
    }
});

test('Preserva contadores de 64 bits', () => {
    assert.equal(
        parseCounter('18446744073709551615'),
        '18446744073709551615'
    );
});

test('Preserva contador igual a zero', () => {
    assert.equal(parseCounter('0'), '0');
});

test('Rejeita contadores inválidos', () => {
    for (const value of [
        null, undefined, '', '-1',
        '1.5', 'abc', true, 100
    ]) {
        assert.equal(parseCounter(value), null);
    }
});

test('Interpreta portas válidas', () => {
    assert.equal(parsePort('51820'), 51820);
    assert.equal(parsePort('65535'), 65535);
    assert.equal(parsePort('1'), 1);
});

test('Rejeita portas inválidas', () => {
    for (const value of [
        '0', '-1', '65536',
        '1.5', '', null, true
    ]) {
        assert.equal(parsePort(value), null);
    }
});

test('Converte segundos corretamente', () => {
    assert.equal(parseDuration('42s'), 42);
});

test('Converte minutos e segundos', () => {
    assert.equal(parseDuration('2m30s'), 150);
});

test('Converte horas, minutos e segundos', () => {
    assert.equal(
        parseDuration('1h2m3s'),
        3723
    );
});

test('Converte semanas e dias', () => {
    assert.equal(
        parseDuration('1w2d3h4m5s'),
        788645
    );
});

test('Preserva duração igual a zero', () => {
    assert.equal(parseDuration('0s'), 0);
    assert.equal(parseDuration('0'), 0);
});

test('Rejeita durações inválidas', () => {
    for (const value of [
        null, undefined, '', '-1s',
        'abc', '2x', '1m1m', '1.5s',
        'never', true
    ]) {
        assert.equal(parseDuration(value), null);
    }
});

test('Normaliza múltiplos allowed addresses', () => {
    assert.deepEqual(
        parseAllowedAddresses(
            '10.10.0.0/24, 192.168.1.0/24, ::/0'
        ),
        [
            '10.10.0.0/24',
            '192.168.1.0/24',
            '::/0'
        ]
    );
});

test('Remove allowed addresses duplicados', () => {
    assert.deepEqual(
        parseAllowedAddresses(
            '10.10.0.0/24,10.10.0.0/24'
        ),
        ['10.10.0.0/24']
    );
});

test('Valida formato da chave pública', () => {
    assert.equal(
        isValidPublicKey(PUBLIC_KEY),
        true
    );

    assert.equal(
        isValidPublicKey('invalid'),
        false
    );

    assert.equal(
        isValidPublicKey(
            Buffer.alloc(32).toString('base64')
        ),
        false
    );
});

test('Handshake recente indica peer ativo', () => {
    assert.equal(
        classifyPeer({
            disabled: false,
            handshakeAgeSeconds: 42
        }),
        'active'
    );
});

test('Handshake no limite permanece ativo', () => {
    assert.equal(
        classifyPeer({
            disabled: false,
            handshakeAgeSeconds: 180
        }),
        'active'
    );
});

test('Handshake antigo indica peer stale', () => {
    assert.equal(
        classifyPeer({
            disabled: false,
            handshakeAgeSeconds: 181
        }),
        'stale'
    );
});

test('Peer desabilitado possui prioridade', () => {
    assert.equal(
        classifyPeer({
            disabled: true,
            handshakeAgeSeconds: 10
        }),
        'disabled'
    );
});

test('Handshake ausente indica estado desconhecido', () => {
    assert.equal(
        classifyPeer({
            disabled: false,
            handshakeAgeSeconds: null
        }),
        'unknown'
    );
});

test('Suporta confirmação de peer nunca conectado', () => {
    assert.equal(
        classifyPeer({
            disabled: false,
            handshakeAgeSeconds: null,
            neverConnected: true
        }),
        'never_connected'
    );
});

test('Estado administrativo desconhecido é ignorado', () => {
    assert.equal(
        classifyPeer({
            disabled: null,
            handshakeAgeSeconds: 10
        }),
        'unknown'
    );
});

test('Normaliza peer WireGuard completo', () => {
    const peer = normalizePeer(
        createPeer(),
        '2026-12-06T03:00:00Z'
    );

    assert.equal(peer.routerosId, '*1');
    assert.equal(peer.interfaceName, 'wg-ubuntu');
    assert.equal(peer.publicKey, PUBLIC_KEY);
    assert.equal(peer.status, 'active');
    assert.equal(peer.rxBytes, '100000');
    assert.equal(peer.txBytes, '200000');
    assert.equal(peer.handshakeAgeSeconds, 42);
    assert.equal(peer.persistentKeepaliveSeconds, 25);

    assert.equal(
        peer.lastHandshakeAt,
        '2026-12-06T02:59:18.000Z'
    );
});

test('Normalização não retorna campos secretos', () => {
    const peer = normalizePeer(
        createPeer({
            'private-key': 'SECRET_PRIVATE',
            'preshared-key': 'SECRET_PRESHARED',
            password: 'SECRET_PASSWORD',
            arbitrary: 'SECRET_ARBITRARY'
        })
    );

    const serialized = JSON.stringify(peer);

    assert.doesNotMatch(
        serialized,
        /SECRET_/
    );

    assert.equal(
        Object.hasOwn(peer, 'private-key'),
        false
    );

    assert.equal(
        Object.hasOwn(peer, 'preshared-key'),
        false
    );
});

test('Rejeita peer sem identificador', () => {
    assert.throws(() => {
        normalizePeer(
            createPeer({ '.id': undefined })
        );
    });
});

test('Rejeita peer sem interface', () => {
    assert.throws(() => {
        normalizePeer(
            createPeer({ interface: '' })
        );
    });
});

test('Rejeita peer sem chave pública válida', () => {
    assert.throws(() => {
        normalizePeer(
            createPeer({ 'public-key': '' })
        );
    });
});

test('Rejeita estado administrativo inválido', () => {
    assert.throws(() => {
        normalizePeer(
            createPeer({ disabled: 'invalid' })
        );
    });
});

test('Handshake ausente não gera timestamp fictício', () => {
    const peer = normalizePeer(
        createPeer({
            'last-handshake': undefined
        })
    );

    assert.equal(peer.lastHandshakeAt, null);
    assert.equal(peer.handshakeAgeSeconds, null);
    assert.equal(peer.status, 'unknown');
});

test('Normaliza peer desabilitado', () => {
    const peer = normalizePeer(
        createPeer({ disabled: 'true' })
    );

    assert.equal(peer.disabled, true);
    assert.equal(peer.status, 'disabled');
});

test('Rejeita timestamp de observação inválido', () => {
    assert.throws(() => {
        normalizePeer(
            createPeer(),
            'invalid'
        );
    });


    test('Calcula taxa WireGuard em bits por segundo', () => {
        assert.equal(
            calculateRate('1000', '7000', 60),
            800
        );
    });
    
    test('Preserva taxa zero quando não existe tráfego', () => {
        assert.equal(
            calculateRate('1000', '1000', 60),
            0
        );
    });
    
    test('Descarta taxa após reinício do contador', () => {
        assert.equal(
            calculateRate('7000', '1000', 60),
            null
        );
    });
    
    test('Calcula diferenças entre contadores de 64 bits', () => {
        assert.equal(
            calculateRate(
                '18446744073709550000',
                '18446744073709550600',
                60
            ),
            80
        );
    });
    
    test('Descarta taxa sem observação anterior', () => {
        assert.equal(
            calculateRate(null, '1000', 60),
            null
        );
    });
    
    test('Descarta intervalos inválidos', () => {
        for (const elapsed of [
            0, -1, NaN, Infinity, null
        ]) {
            assert.equal(
                calculateRate('1000', '7000', elapsed),
                null
            );
        }
    });
    
    test('Descarta observações excessivamente antigas', () => {
        assert.equal(
            calculateRate('1000', '7000', 181),
            null
        );
    });
    
    test('Respeita intervalo máximo personalizado', () => {
        assert.equal(
            calculateRate('1000', '7000', 91, 90),
            null
        );
    });
    
    test('Utiliza intervalo fracionário real', () => {
        assert.equal(
            calculateRate('1000', '2000', 2.5),
            3200
        );
    });    

});
