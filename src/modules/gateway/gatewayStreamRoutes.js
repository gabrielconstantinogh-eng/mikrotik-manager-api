'use strict';

const { validateId } = require('../provisioning/provisioningValidation');
const { hashGatewayTicket } = require('./gatewayContract');
const { createGatewayFrontend } = require('./gatewayFrontend');

const PATH = '/gateway/stream';
const SUBPROTOCOL = 'mkm-gateway-v1';
const MAX_FRAME = 64 * 1024;
const MAX_BUFFER = 256 * 1024;
const MAX_CONNECTIONS = 16;

function websocketOptions() {
    return {
        options: { maxPayload: MAX_FRAME, perMessageDeflate: false },
        errorHandler(_error, socket) { socket.terminate(); },
        preClose(done) {
            for (const socket of this.websocketServer.clients) socket.terminate();
            this.websocketServer.close(done);
        }
    };
}

function bridge(socket, actor, ticket, frontend, release) {
    const controller = new AbortController();
    let upstream, ended = false, ready = false, pong = true;
    let heartbeat, writing = false;
    function finish() {
        if (ended) return;
        ended = true;
        clearInterval(heartbeat);
        controller.abort();
        upstream?.destroy();
        socket.terminate();
        release();
    }
    // Attach synchronously before any asynchronous broker handshake.
    socket.on('error', finish);
    socket.once('close', finish);
    socket.on('pong', () => { pong = true; });
    socket.on('message', (data, binary) => {
        if (ended) return;
        if (!ready || !binary || !Buffer.isBuffer(data) || data.length > MAX_FRAME
            || upstream.destroyed || upstream.writableLength + data.length > MAX_BUFFER) {
            return finish();
        }
        if (!upstream.write(data)) socket.pause();
    });
    heartbeat = setInterval(() => {
        if (!pong || socket.readyState !== 1) return finish();
        pong = false;
        try { socket.ping(); } catch { finish(); }
    }, 30000);
    void (async () => {
        try {
            upstream = await frontend.open({actor,ticket,signal:controller.signal});
            if (ended) { upstream.destroy(); return; }
            upstream.on('error',finish);
            upstream.once('close',finish);
            upstream.once('end',finish);
            upstream.on('drain',()=>{if (!ended) socket.resume();});
            if (upstream.destroyed || upstream.readableEnded || socket.readyState !== 1) return finish();
            // READY is the sole text control frame. No client bytes until
            // the broker has redeemed the ticket and connected upstream.
            ready = true;
            socket.send('READY', {binary:false}, error=>{
                if (error || ended) return finish();
                upstream.on('data', chunk=>{
                    if (ended) return;
                    upstream.pause();
                    if (writing || chunk.length > MAX_FRAME || socket.bufferedAmount > MAX_BUFFER) return finish();
                    writing = true;
                    try {
                        socket.send(chunk,{binary:true},err=>{
                            writing = false;
                            if (err || ended) return finish();
                            upstream.resume();
                        });
                    } catch { finish(); }
                });
                upstream.resume();
            });
        } catch { finish(); }
    })();
}

async function gatewayStreamRoutes(app,{frontend=createGatewayFrontend()}={}) {
    let active = 0;
    app.get(PATH,{
        websocket:true,
        logLevel:'silent',
        onRequest:async(req,reply)=>{
            reply.header('Cache-Control','no-store');
            // Desktop main process only. No browser Origin, cookies or
            // query-string credentials, no forwarding destination headers.
            if (req.raw.url!==PATH || req.headers.origin!==undefined ||
                req.headers.cookie!==undefined ||
                req.headers['sec-websocket-protocol']!==SUBPROTOCOL ||
                !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(req.headers.authorization||'')) {
                return reply.code(400).send({error:'GATEWAY_INVALID_UPGRADE'});
            }
            try { hashGatewayTicket(req.headers['x-mkm-gateway-ticket']); }
            catch { return reply.code(400).send({error:'GATEWAY_INVALID_UPGRADE'}); }
        },
        preHandler:[app.authenticate,async(req,reply)=>{
            try { validateId(req.user?.sub);validateId(req.user?.sid); }
            catch { return reply.code(401).send({error:'GATEWAY_AUTH_REQUIRED'}); }
        }],
        config:{rateLimit:{max:10,timeWindow:'1 minute',hook:'preHandler',
            keyGenerator:req=>String(req.user?.sub??req.ip)}}
    },(socket,req)=>{
        if (active>=MAX_CONNECTIONS) return socket.terminate();
        active++;
        bridge(socket,{sub:req.user.sub,sid:req.user.sid},
            req.headers['x-mkm-gateway-ticket'],frontend,()=>{active--;});
    });
}
module.exports={gatewayStreamRoutes,websocketOptions,PATH,SUBPROTOCOL,MAX_FRAME,MAX_CONNECTIONS};
