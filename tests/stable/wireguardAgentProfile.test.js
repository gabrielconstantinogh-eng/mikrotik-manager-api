'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {assertAgentProfile}=require('../../src/modules/wireguard/wireguardAgentProfile');
const {agentDatabaseConfig}=require('../../src/modules/wireguard/wireguardAgentDatabase');
const {deploymentProfile}=require('../../src/config/deploymentProfile');
function envFor(name){
    const p=deploymentProfile(name);
    return {MKM_DEPLOYMENT_PROFILE:name,WIREGUARD_AGENT_INTERFACE:p.hub,
        WIREGUARD_AGENT_DB_NAME:p.database,WIREGUARD_AGENT_DB_PORT:String(p.dbPort),
        WIREGUARD_AGENT_DB_SOCKET:'/run/postgresql'};
}
test('agent matches selected database, role and namespace',()=>{
    for(const name of ['lab','primary']){
        const p=deploymentProfile(name),env=envFor(name);
        const stat=path=>{
            assert.ok(['/proc/self/ns/net',name==='primary'?'/run/mkm-primary-agent-netns':'/run/netns/'+p.namespace].includes(path));
            return {dev:1,ino:2};
        };
        assert.equal(assertAgentProfile(env,stat),p);
        const db=agentDatabaseConfig(env);
        assert.equal(db.database,p.database);
        assert.equal(db.port,p.dbPort);
        assert.equal(db.user,p.agentRole);
    }
});
test('agent rejects crossed configuration and namespace before use',()=>{
    const primary=envFor('primary'),lab=envFor('lab');
    const stat=()=>({dev:1,ino:2});
    for(const k of ['WIREGUARD_AGENT_INTERFACE','WIREGUARD_AGENT_DB_NAME','WIREGUARD_AGENT_DB_PORT']){
        assert.throws(()=>assertAgentProfile({...primary,[k]:lab[k]},stat));
    }
    assert.throws(()=>agentDatabaseConfig({...primary,WIREGUARD_AGENT_DB_NAME:lab.WIREGUARD_AGENT_DB_NAME}));
    assert.throws(()=>agentDatabaseConfig({...primary,WIREGUARD_AGENT_DB_SOCKET:'/tmp'}));
    assert.throws(()=>assertAgentProfile(primary,path=>({dev:1,ino:path.startsWith('/proc')?2:3})));
    const {MKM_DEPLOYMENT_PROFILE,...missing}=primary;
    assert.throws(()=>assertAgentProfile(missing,stat));
    assert.equal(assertAgentProfile({WIREGUARD_AGENT_INTERFACE:'mkm-hub'},stat),null);
});
