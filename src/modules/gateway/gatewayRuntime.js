'use strict';

const net = require('node:net');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { lstatSync } = require('node:fs');
const { validateTarget } = require('./gatewayTransportRepository');
const { assertNamespace, assertRoute } = require('./gatewayKernelGuard');

const BROKER_SOCKET = '/run/mkm-gateway-broker.sock';
const SOURCE = '10.10.0.1';
const DB_USER = 'mkm_gateway_transport';
const exec = promisify(execFile);

function assertBrokerPrivileges(status, uid, euid) {
    if (!Number.isInteger(uid) || uid <= 0 || uid !== euid
        || !/^NoNewPrivs:\s+1$/m.test(status)
        || !['CapInh','CapPrm','CapEff','CapBnd','CapAmb'].every(field =>
            new RegExp('^'+field+':\\s+0+$','m').test(status))) {
        throw Error('BROKER_PRIVILEGES');
    }
}

function databaseConfig(env) {
    const database = env.MKM_GATEWAY_DB_NAME;
    const port = env.MKM_GATEWAY_DB_PORT;
    if (typeof database !== 'string' || !/^[a-z][a-z0-9_]{0,62}$/.test(database)
        || typeof port !== 'string' || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port)>65535) {
        throw Error('BROKER_DATABASE_CONFIG');
    }
    // Local peer authentication only. No URL, password, TLS or host override.
    return {host:'/run/postgresql',port:Number(port),database,user:DB_USER,
        password:'',ssl:false,max:4,connectionTimeoutMillis:1200,
        statement_timeout:1200,query_timeout:1800,
        application_name:'mkm-gateway-transport',options:'-c search_path=pg_catalog,public'};
}

function activationFd(env, pid, stat = lstatSync) {
    if (env.LISTEN_PID !== String(pid) || env.LISTEN_FDS !== '1'
        || env.LISTEN_FDNAMES !== 'gateway') throw Error('BROKER_ACTIVATION');
    const s = stat(BROKER_SOCKET);
    if (!s.isSocket() || s.uid !== 0 || (s.mode & 0o777) !== 0o660) {
        throw Error('BROKER_SOCKET');
    }
    return 3;
}

async function inspectRoute(host, port) {
    return (await exec('/usr/sbin/ip',['-j','-4','route','get',host,'ipproto','tcp','dport',String(port)],{
        timeout:700,maxBuffer:32768,env:{PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LC_ALL:'C'}
    })).stdout;
}

function createRuntimeNetwork({ guard, checkNamespace = assertNamespace, route = inspectRoute,
    connect = net.createConnection } = {}) {
    if (typeof guard?.verifyPeer !== 'function') throw Error('BROKER_GUARD_REQUIRED');
    return {
        async verifyPeer(value) {
            try {
                const target = validateTarget(value);
                checkNamespace();
                // Verify route under the unprivileged broker UID as well as
                // the privileged guard's view. No commands from the client.
                assertRoute(await route(target.host,target.port),target.host);
                if (await guard.verifyPeer(target) !== true) return false;
                checkNamespace();
                return true;
            } catch { return false; }
        },
        dial(value) {
            const target = validateTarget(value);
            checkNamespace();
            // Bind the dedicated hub source. Never use DNS or a fallback.
            return connect({host:target.host,port:target.port,family:4,localAddress:SOURCE});
        }
    };
}

module.exports = { BROKER_SOCKET, DB_USER, SOURCE, assertBrokerPrivileges, databaseConfig,
    activationFd, createRuntimeNetwork };
