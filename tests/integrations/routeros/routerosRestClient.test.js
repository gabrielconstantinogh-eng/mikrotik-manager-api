
const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');

const {
    RouterOSRestClient
} = require('../../../src/integrations/routeros/routerosRestClient');

function createHarness(t, responseBody) {
    const calls = [];

    // Evita leitura de certificados reais
    // e utiliza somente credenciais fictícias.

    const client = Object.create(
        RouterOSRestClient.prototype
    );

    Object.assign(client, {
        host: '10.10.0.2',
        port: 8443,
        username: 'test-user',
        password: 'test-password',
        ca: Buffer.from('fake-ca')
    });

    t.mock.method(
        https,
        'request',
        (options, callback) => {
            const request = new EventEmitter();

            request.end = payload => {
                calls.push({
                    options,
                    payload
                });

                queueMicrotask(() => {
                    const response = new EventEmitter();

                    response.statusCode = 200;

                    callback(response);

                    response.emit(
                        'data',
                        Buffer.from(
                            JSON.stringify(responseBody)
                        )
                    );

                    response.emit('end');
                    request.emit('close');
                });
            };

            request.destroy = error => {
                request.emit('error', error);
                request.emit('close');
            };

            return request;
        }
    );

    return { client, calls };
}


test('Solicita somente propriedades autorizadas dos peers', async t => {
    const response = [{
        '.id': '*1',
        interface: 'wg-test',
        rx: '1000',
        tx: '2000'
    }];

    const { client, calls } =
        createHarness(t, response);

    const result = await client.getWireGuardPeers();

    assert.deepEqual(result, response);
    assert.equal(calls.length, 1);

    const options = calls[0].options;

    assert.equal(options.method, 'GET');

    const url = new URL(
        options.path,
        'https://router.test'
    );

    assert.equal(
        url.pathname,
        '/rest/interface/wireguard/peers'
    );

    const properties = url.searchParams
        .get('.proplist')
        .split(',');

    assert.deepEqual(properties, [
        '.id',
        'interface',
        'public-key',
        'name',
        'comment',
        'disabled',
        'allowed-address',
        'endpoint-address',
        'endpoint-port',
        'current-endpoint-address',
        'current-endpoint-port',
        'persistent-keepalive',
        'last-handshake',
        'rx',
        'tx'
    ]);

    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.minVersion, 'TLSv1.2');
});


test('Não solicita chave privada das interfaces WireGuard', async t => {
    const { client, calls } =
        createHarness(t, []);

    await client.getWireGuardInterfaces();

    const url = new URL(
        calls[0].options.path,
        'https://router.test'
    );

    assert.equal(
        url.pathname,
        '/rest/interface/wireguard'
    );

    const properties = url.searchParams
        .get('.proplist')
        .split(',');

    assert.deepEqual(properties, [
        '.id',
        'name',
        'comment',
        'disabled',
        'running',
        'mtu',
        'listen-port',
        'public-key'
    ]);
});


test('Rejeita resposta contendo propriedade sensível', async t => {
    const { client } = createHarness(t, [{
        '.id': '*1',
        'preshared-key': 'fake-secret'
    }]);

    await assert.rejects(
        client.getWireGuardPeers(),
        { code: 'INVALID_WIREGUARD_RESPONSE' }
    );
});


test('Rejeita resposta WireGuard que não seja uma lista', async t => {
    const { client } = createHarness(t, {
        invalid: true
    });

    await assert.rejects(
        client.getWireGuardPeers(),
        { code: 'INVALID_WIREGUARD_RESPONSE' }
    );
});


test('Bloqueia tentativa de manipular a lista de propriedades', async t => {
    const { client, calls } =
        createHarness(t, []);

    await assert.rejects(
        client.request(
            '/interface/wireguard?.proplist=private-key'
        ),
        { code: 'INVALID_ENDPOINT' }
    );

    assert.deepEqual(calls, []);
});


test('Preserva funcionamento da sondagem ping', async t => {
    const { client, calls } =
        createHarness(t, []);

    await client.ping({
        address: '8.8.8.8',
        interfaceName: 'ether1',
        sourceAddress: '192.168.15.200'
    });

    assert.equal(
        calls[0].options.path,
        '/rest/ping'
    );

    assert.equal(
        calls[0].options.method,
        'POST'
    );

    assert.deepEqual(
        JSON.parse(calls[0].payload),
        {
            address: '8.8.8.8',
            interface: 'ether1',
            'src-address': '192.168.15.200',
            count: '3',
            interval: '300ms'
        }
    );
});


test('Bloqueia corpo de requisição em consultas WireGuard', async t => {
    const { client, calls } =
        createHarness(t, []);

    await assert.rejects(
        client.request(
            '/interface/wireguard/peers',
            { unexpected: true }
        )
    );

    assert.deepEqual(calls, []);
});