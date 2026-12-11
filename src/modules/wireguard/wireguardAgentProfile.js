'use strict';
const {statSync}=require('node:fs');
const {deploymentProfile}=require('../../config/deploymentProfile');

function assertAgentProfile(env, stat=statSync) {
    // Existing deployments and disposable legacy fixtures retain their
    // previous behavior; the new primary interface always requires a profile.
    if (env.MKM_DEPLOYMENT_PROFILE === undefined) {
        if (env.WIREGUARD_AGENT_INTERFACE === 'mkm-primary'
            || env.WIREGUARD_AGENT_DB_NAME === 'mikrotik_manager')
            throw Error('AGENT_PROFILE_REQUIRED');
        return null;
    }
    const p=deploymentProfile(env.MKM_DEPLOYMENT_PROFILE);
    if (env.WIREGUARD_AGENT_INTERFACE !== p.hub
        || env.WIREGUARD_AGENT_DB_NAME !== p.database
        || env.WIREGUARD_AGENT_DB_PORT !== String(p.dbPort)
        || env.WIREGUARD_AGENT_DB_SOCKET !== '/run/postgresql')
        throw Error('AGENT_PROFILE_MISMATCH');
    const actual=stat('/proc/self/ns/net');
    const expected=stat(p.name==='primary'?'/run/mkm-primary-agent-netns':'/run/netns/'+p.namespace);
    if (actual.dev!==expected.dev || actual.ino!==expected.ino)
        throw Error('AGENT_NAMESPACE_MISMATCH');
    return p;
}
module.exports={assertAgentProfile};
