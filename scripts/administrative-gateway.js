'use strict';

const fs = require('node:fs');
const { Pool } = require('pg');
const { createGatewayBroker } = require('../src/modules/gateway/gatewayBroker');
const { createTransportRepository } = require('../src/modules/gateway/gatewayTransportRepository');
const { createGuardClient, assertSocket } = require('../src/modules/gateway/gatewayGuardProtocol');
const { assertNamespace } = require('../src/modules/gateway/gatewayKernelGuard');
const { databaseConfig, assertBrokerPrivileges, activationFd, createRuntimeNetwork } =
    require('../src/modules/gateway/gatewayRuntime');

const {deploymentProfile}=require('../src/config/deploymentProfile');

async function main() {
    if (process.env.MKM_GATEWAY_RUNTIME_ENABLED !== '1') throw Error('BROKER_DISABLED');
    assertBrokerPrivileges(fs.readFileSync('/proc/self/status','utf8'),process.getuid(),process.geteuid());
    const profile=deploymentProfile(process.env.MKM_DEPLOYMENT_PROFILE ?? 'lab');
    const db=databaseConfig(process.env);
    assertNamespace(profile.namespaceHandle);
    assertSocket(profile.guardSocket);
    const fd = activationFd(process.env, process.pid);
    const pool = new Pool(db);
    pool.on('error', () => console.error('GATEWAY_DB_CONNECTION_LOST'));
    let broker, closing = false, receiptError = false;
    async function stop(failed = false) {
        if (failed) process.exitCode = 1;
        if (closing) return;
        closing = true;
        try {
            if (broker) await broker.close();
            await pool.end();
        } catch { process.exitCode = 1; }
        if (receiptError) process.exitCode = 1;
    }
    try {
        const ready = await pool.query("SELECT current_user=$1 AND to_regprocedure('public.mkm_gateway_unclosed(bigint)') IS NOT NULL AND has_function_privilege(current_user,'public.mkm_gateway_claim(bigint,bigint,bytea)','EXECUTE') AND has_function_privilege(current_user,'public.mkm_gateway_live(bigint)','EXECUTE') AND has_function_privilege(current_user,'public.mkm_gateway_end(bigint,text)','EXECUTE') AND NOT has_function_privilege(current_user,'public.mkm_gateway_issue(bigint,bigint,bigint,text,bytea)','EXECUTE') AND NOT has_table_privilege(current_user,'public.gateway_sessions','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AND NOT has_table_privilege(current_user,'public.gateway_operators','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS allowed",[profile.transportRole]);
        if (ready.rows[0]?.allowed !== true) throw Error('BROKER_DB_ROLE');
        const startup = await pool.query('SELECT public.mkm_gateway_start_allowed() AS allowed');
        if (startup.rows[0]?.allowed !== true) throw Error('BROKER_ORPHAN_FENCE');
        const network = createRuntimeNetwork({profile:profile.name,guard:createGuardClient({profile:profile.name})});
        broker = createGatewayBroker({
            profile:profile.name,repository:createTransportRepository(pool,{profile:profile.name}), ...network,
            // Allow bounded DB + Unix guard round-trips, including two checks
            // during setup. Any timeout destroys both data sockets.
            handshakeMs:10000, checkTimeoutMs:5000,
            onReceiptError:() => {
                receiptError = true;
                console.error('GATEWAY_RECEIPT_PENDING');
                // Stop new claims; a trusted recovery procedure is required.
                void stop(true);
            }
        });
        broker.server.on('error', () => {console.error('GATEWAY_SOCKET_FAILED');void stop(true);});
        process.once('SIGTERM',()=>void stop());
        process.once('SIGINT',()=>void stop());
        broker.server.listen({fd},()=>console.log('GATEWAY_BROKER_READY'));
    } catch {
        await stop(true);
        throw Error('BROKER_START_FAILED');
    }
}

if (require.main === module) {
    main().catch(()=>{console.error('GATEWAY_BROKER_START_REFUSED');process.exitCode=1;});
}
