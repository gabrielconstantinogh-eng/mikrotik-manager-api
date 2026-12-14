'use strict';

const net = require('node:net');
const { lstatSync } = require('node:fs');
const { validateId } = require('../provisioning/provisioningValidation');
const { hashGatewayTicket } = require('./gatewayContract');
const { BROKER_SOCKET } = require('./gatewayRuntime');
const {deploymentProfile}=require('../../config/deploymentProfile');

// This is a trusted frontend boundary. Actor must be supplied by verified
// authentication, not request body, URL parameters or client headers.
function encodeBrokerHandshake(actor, ticket) {
    const sub = validateId(actor?.sub);
    const sid = validateId(actor?.sid);
    hashGatewayTicket(ticket);
    return Buffer.from('MKM1 '+sub+' '+sid+' '+ticket+'\n','ascii');
}

function assertBrokerSocket(path = BROKER_SOCKET, {
    stat = lstatSync, groups = process.getgroups()
} = {}) {
    const s = stat(path);
    if (!s.isSocket() || s.uid !== 0 || !groups.includes(s.gid)
        || (s.mode & 0o777) !== 0o660) throw Error('GATEWAY_FRONTEND_SOCKET');
}

function createGatewayFrontend({
    profile=process.env.MKM_DEPLOYMENT_PROFILE ?? 'lab', socketPath = deploymentProfile(profile).brokerSocket, checkSocket = assertBrokerSocket,
    connect = net.createConnection, timeoutMs = 12000
} = {}) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs<1 || timeoutMs>15000) {
        throw Error('GATEWAY_FRONTEND_TIMEOUT');
    }
    async function open({actor,ticket,signal} = {}) {
        const frame = encodeBrokerHandshake(actor,ticket);
        if (signal?.aborted) {
            frame.fill(0);
            throw Error('GATEWAY_FRONTEND_REFUSED');
        }
        let socket;
        try {
            checkSocket(socketPath);
            socket = connect(socketPath);
            // Keep the socket in readable mode. read(3) consumes only the
            // acknowledgement, preserving even a coalesced upstream banner.
            socket.pause();
            socket.on('error',()=>{});
            await new Promise((resolve,reject)=>{
                let done=false;
                const timer=setTimeout(fail,timeoutMs);
                function settle(error) {
                    if (done) return;
                    done=true;
                    clearTimeout(timer);
                    socket.removeListener('connect',send);
                    socket.removeListener('readable',read);
                    socket.removeListener('end',fail);
                    socket.removeListener('close',fail);
                    socket.removeListener('error',fail);
                    signal?.removeEventListener('abort',fail);
                    if(error) reject(error); else resolve();
                }
                function fail() { settle(Error('GATEWAY_FRONTEND_REFUSED')); }
                function send() {
                    if (done) return;
                    // Zero only after the write callback, not while queued.
                    socket.write(frame, error=>{
                        frame.fill(0);
                        if(error) fail();
                    });
                }
                function read() {
                    const ack=socket.read(3);
                    if(ack===null) return;
                    if(!ack.equals(Buffer.from('OK\n'))) return fail();
                    settle();
                }
                socket.once('connect',send);
                socket.on('readable',read);
                socket.once('end',fail);
                socket.once('close',fail);
                socket.once('error',fail);
                signal?.addEventListener('abort',fail,{once:true});
                if (signal?.aborted || socket.destroyed) fail();
            });
            if (signal?.aborted || socket.destroyed) throw Error('GATEWAY_FRONTEND_REFUSED');
            // Caller owns the returned paused socket and must destroy it on
            // external disconnect. No automatic retries: ticket is one-use.
            return socket;
        } catch {
            socket?.destroy();
            throw Error('GATEWAY_FRONTEND_REFUSED');
        } finally {
            // Callback is normally settled by acknowledgement. On failure
            // socket is destroyed and frame can no longer be transmitted.
            frame.fill(0);
        }
    }
    return {open};
}

module.exports = {encodeBrokerHandshake,assertBrokerSocket,createGatewayFrontend};
