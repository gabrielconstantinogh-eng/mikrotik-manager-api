const net = require('node:net');
const { validateId } = require('../../modules/provisioning/provisioningValidation');
const { address } = require('../../modules/wireguard/wireguardAdapter');

const {deploymentProfile}=require('../../config/deploymentProfile');
const SOCKET_PATH = '/run/mkm-monitor-transport/rest.sock';
const MAX_LINE = 96;
const REQUEST_TIMEOUT = 5000;
const REST_PORT = 8443;

function destination(id, host, profile='lab') {
    return { id: validateId(id), host: address(host,profile) };
}
function parseRequest(line,profile='lab') {
    const match = /^(MKM1|MKMA1) ([1-9]\d{0,18}) ([0-9.]{7,15})\n$/.exec(line);
    if (!match) throw new Error('INVALID_REQUEST');
    const target=destination(match[2],match[3],profile);
    return match[1]==='MKMA1'?{...target,activation:true}:target;
}
function tunnelError(code) {
    const error = new Error('Canal interno de monitoramento indisponível.');
    error.code = code;
    return error;
}
function socketPath(path) {
    if (typeof path !== 'string' || !/^\/[A-Za-z0-9_./-]+$/.test(path) ||
        path.split('/').includes('..') || Buffer.byteLength(path)>100) throw tunnelError('MONITOR_TRANSPORT_CONFIG');
    return path;
}

function connectMonitorTunnel({ id, host, profile='lab', path = deploymentProfile(profile).monitorSocket, timeout = REQUEST_TIMEOUT, activation = false }) {
    const target = destination(id,host,profile);
    if(profile==='primary'&&path!==deploymentProfile(profile).monitorSocket)throw tunnelError('MONITOR_TRANSPORT_CONFIG');
    return new Promise((resolve,reject)=>{
        let socket;
        try { socket=net.createConnection({path:socketPath(path)}); }
        catch { reject(tunnelError('MONITOR_TRANSPORT_UNAVAILABLE')); return; }
        let settled=false, buffer=Buffer.alloc(0);
        const timer=setTimeout(()=>fail('MONITOR_TRANSPORT_TIMEOUT'),timeout);
        function fail(code) {
            if(settled)return;
            settled=true;
            clearTimeout(timer);
            socket.destroy();
            reject(tunnelError(code));
        }
        socket.on('error',()=>fail('MONITOR_TRANSPORT_UNAVAILABLE'));
        socket.once('close',()=>fail('MONITOR_TRANSPORT_UNAVAILABLE'));
        socket.once('connect',()=>socket.write((activation===true?'MKMA1 ':'MKM1 ')+target.id+' '+target.host+'\n'));
        function receive(chunk) {
            buffer=Buffer.concat([buffer,chunk]);
            if(buffer.length>MAX_LINE) return fail('MONITOR_TRANSPORT_PROTOCOL');
            const newline=buffer.indexOf(10);
            if(newline<0)return;
            if(newline!==buffer.length-1)return fail('MONITOR_TRANSPORT_PROTOCOL');
            const line=buffer.toString('ascii');
            if(line!=='OK\n') {
                // A remote TCP failure is distinct from local broker/permission failure.
                return fail(line==='CONNECT\n'?'CONNECTION_ERROR':
                    line==='DENIED\n'?'MONITOR_TRANSPORT_DENIED':
                    'MONITOR_TRANSPORT_UNAVAILABLE');
            }
            settled=true;
            clearTimeout(timer);
            socket.removeListener('data',receive);
            socket.pause();
            resolve(socket);
        }
        socket.on('data',receive);
    });
}
module.exports={SOCKET_PATH,MAX_LINE,REQUEST_TIMEOUT,REST_PORT,destination,parseRequest,socketPath,connectMonitorTunnel};
