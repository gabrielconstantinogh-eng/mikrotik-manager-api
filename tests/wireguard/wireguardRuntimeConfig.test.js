const {test}=require('node:test');
const assert=require('node:assert/strict');
const {agentDatabaseConfig}=require('../../src/modules/wireguard/wireguardAgentDatabase');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const root=resolve(__dirname,'../..');
const env={WIREGUARD_AGENT_DB_SOCKET:'/run/postgresql',WIREGUARD_AGENT_DB_NAME:'mkm_test',
    DB_HOST:'production.example',DB_USER:'api',DB_PASSWORD:'secret',PGUSER:'postgres'};

test('Agente usa somente socket Unix, role fixa e pool próprio',()=>{
    const config=agentDatabaseConfig(env);
    assert.equal(config.host,'/run/postgresql');
    assert.equal(config.database,'mkm_test');
    assert.equal(config.user,'mkm_wireguard_agent');
    assert.equal(config.password,'');
    assert.equal(config.max,1);
    for(const host of ['127.0.0.1','localhost','/','/tmp/../run/postgresql','/tmp/socket;id',undefined])
        assert.throws(()=>agentDatabaseConfig({...env,WIREGUARD_AGENT_DB_SOCKET:host}));
    for(const name of ['x;drop','',undefined])
        assert.throws(()=>agentDatabaseConfig({...env,WIREGUARD_AGENT_DB_NAME:name}));
    assert.throws(()=>agentDatabaseConfig({...env,WIREGUARD_AGENT_DB_PORT:'65536'}));
});

test('Templates de supervisão restringem processo e mantêm flag desabilitada',()=>{
    const read=name=>readFileSync(resolve(root,'deploy/wireguard',name),'utf8');
    const service=read('mikrotik-wireguard-agent.service');
    for(const setting of ['User=mkm_wireguard_agent','NetworkNamespacePath=/run/netns/mkm-vpn',
        'NoNewPrivileges=yes','CapabilityBoundingSet=CAP_NET_ADMIN','AmbientCapabilities=CAP_NET_ADMIN',
        'RestrictNamespaces=yes','ProtectSystem=strict','/usr/bin/flock -n -E 75',
        'RuntimeDirectoryPreserve=yes','MemoryMax=128M'])
        assert.ok(service.includes(setting),setting);
    assert.match(read('mikrotik-wireguard-agent.timer'),/^OnUnitInactiveSec=10s$/m);
    assert.match(read('agent.env.example'),/^WIREGUARD_AGENT_ENABLED=0$/m);
    assert.match(read('isolation.nft'),/chain forward\s*\{[^}]*policy drop;/);
});
