'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');
const { BROKER_SOCKET, DB_USER, assertBrokerPrivileges, databaseConfig, activationFd,
    createRuntimeNetwork } = require('../../src/modules/gateway/gatewayRuntime');

const status = 'NoNewPrivs:\t1\n'+['CapInh','CapPrm','CapEff','CapBnd','CapAmb']
    .map(x=>x+':\t0000000000000000').join('\n');
const target = (extra={})=>({
    id:'7',equipmentId:'3',reservationId:'4',host:'10.10.0.4',port:8291,
    protocol:'winbox',wgPublicKey:Buffer.alloc(32,7).toString('base64'),
    sshFingerprint:null,deadlineAt:new Date(Date.now()+60000).toISOString(),...extra
});
const env = {MKM_GATEWAY_DB_NAME:'mkm_gateway_test',MKM_GATEWAY_DB_PORT:'55432'};
const validRoute = JSON.stringify([{dst:'10.10.0.4',dev:'mkm-hub',prefsrc:'10.10.0.1'}]);

test('runtime broker requires non-root, NoNewPrivileges and no Linux capabilities',()=>{
    assert.doesNotThrow(()=>assertBrokerPrivileges(status,1001,1001));
    for(const [s,uid,euid] of [
        [status,0,0],[status,1001,0],
        [status.replace('NoNewPrivs:\t1','NoNewPrivs:\t0'),1001,1001],
        [status.replace('CapEff:\t0000000000000000','CapEff:\t0000000000001000'),1001,1001],
        [status.replace('CapBnd','Unknown'),1001,1001]
    ]) assert.throws(()=>assertBrokerPrivileges(s,uid,euid));
});

test('runtime database uses fixed local peer-auth identity and bounded queries',()=>{
    const config=databaseConfig({...env,PGHOST:'evil',PGUSER:'postgres',PGPASSWORD:'secret'});
    assert.equal(config.host,'/run/postgresql');
    assert.equal(config.user,DB_USER);
    assert.equal(config.password,'');
    assert.equal(config.port,55432);
    assert.equal(config.database,'mkm_gateway_test');
    assert.equal(config.ssl,false);
    assert.equal(config.max,4);
    assert.ok(config.statement_timeout<=1200 && config.query_timeout<=1800);
    for(const e of [{},{...env,MKM_GATEWAY_DB_NAME:'postgres://host/db'},
        {...env,MKM_GATEWAY_DB_PORT:'0'},{...env,MKM_GATEWAY_DB_PORT:'65536'},
        {...env,MKM_GATEWAY_DB_PORT:'5432x'}]) assert.throws(()=>databaseConfig(e));
});

test('runtime accepts one systemd activation descriptor and root-owned restricted socket',()=>{
    const e={LISTEN_PID:'42',LISTEN_FDS:'1',LISTEN_FDNAMES:'gateway'};
    const stat=path=>{assert.equal(path,BROKER_SOCKET);return {isSocket:()=>true,uid:0,mode:0o140660};};
    assert.equal(activationFd(e,42,stat),3);
    for(const bad of [{LISTEN_PID:'41'},{LISTEN_FDS:'2'},{LISTEN_FDNAMES:'other'}]) {
        assert.throws(()=>activationFd({...e,...bad},42,stat));
    }
    for(const s of [{uid:1000},{mode:0o140666},{isSocket:()=>false}]) {
        assert.throws(()=>activationFd(e,42,path=>({...stat(path),...s})));
    }
});

test('runtime checks local route and privileged guard then dials only the authorized IPv4 endpoint',async()=>{
    const calls=[];
    const network=createRuntimeNetwork({
        guard:{verifyPeer:async t=>{calls.push(['guard',t.host,t.port]);return true;}},
        checkNamespace:()=>calls.push(['namespace']),
        route:async (...args)=>{calls.push(['route',...args]);return validRoute;},
        connect:opts=>{calls.push(['dial',opts]);return 'fixture';}
    });
    assert.equal(await network.verifyPeer(target()),true);
    assert.equal(network.dial(target()),'fixture');
    assert.deepEqual(calls,[
        ['namespace'],['route','10.10.0.4',8291],['guard','10.10.0.4',8291],
        ['namespace'],['namespace'],['dial',{host:'10.10.0.4',port:8291,family:4,localAddress:'10.10.0.1'}]
    ]);
    const ssh=target({protocol:'ssh',port:22,sshFingerprint:'SHA256:'+'A'.repeat(43)});
    assert.equal(await network.verifyPeer(ssh),true);
    assert.equal(network.dial(ssh),'fixture');
    assert.equal(calls.at(-1)[1].port,22);
});

test('runtime verification fails closed for bad route, guard, namespace or destination',async()=>{
    const base={guard:{verifyPeer:async()=>true},checkNamespace:()=>{},
        route:async()=>validRoute,connect:()=>assert.fail('unexpected dial')};
    for(const options of [
        {guard:{verifyPeer:async()=>false}},
        {guard:{verifyPeer:async()=>{throw Error('failure');}}},
        {route:async()=>JSON.stringify([{dst:'10.10.0.4',dev:'eth0',prefsrc:'10.10.0.1'}])},
        {checkNamespace:()=>{throw Error('wrong namespace');}}
    ]) assert.equal(await createRuntimeNetwork({...base,...options}).verifyPeer(target()),false);
    const network=createRuntimeNetwork(base);
    for(const bad of [target({host:'127.0.0.1'}),target({port:443}),target({host:'10.10.0.1'})]){
        assert.equal(await network.verifyPeer(bad),false);
        assert.throws(()=>network.dial(bad));
    }
    assert.throws(()=>createRuntimeNetwork());
});

test('runtime executable refuses to start without explicit opt-in',()=>{
    const result=spawnSync(process.execPath,[resolve(__dirname,'../../scripts/administrative-gateway.js')],
        {encoding:'utf8',env:{PATH:'/usr/bin:/bin'},timeout:4000});
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
    assert.equal(result.stderr,'GATEWAY_BROKER_START_REFUSED\n');
});
