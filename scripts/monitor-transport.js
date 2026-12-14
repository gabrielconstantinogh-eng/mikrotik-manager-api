const {Pool}=require('pg');
const fs=require('node:fs');
const {dirname}=require('node:path');
const {createMonitorBroker,createAuthorization}=require('../src/modules/wireguard/monitorBroker');
const {SOCKET_PATH,socketPath}=require('../src/integrations/routeros/monitorTunnel');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');

const {deploymentProfile}=require('../src/config/deploymentProfile');
const {assertBootstrapNamespace}=require('../src/modules/bootstrap/bootstrapRuntime');
async function main(){
    if(process.env.MKM_MONITOR_TRANSPORT_ENABLED!=='1'){
        console.log('Canal de monitoramento desabilitado.');
        return;
    }
    const explicit=process.env.MKM_DEPLOYMENT_PROFILE;
    const profile=deploymentProfile(explicit ?? 'lab');
    if(explicit===undefined&&process.env.MKM_MONITOR_DB_NAME==='mikrotik_manager')throw Error('PROFILE_REQUIRED');
    if(explicit!==undefined)assertBootstrapNamespace(undefined,profile.name);
    const path=socketPath(process.env.MKM_MONITOR_TRANSPORT_SOCKET||profile.monitorSocket);
    if(profile.name==='primary'&&path!==profile.monitorSocket)throw Error('MONITOR_SOCKET_PROFILE');
    const dir=fs.lstatSync(dirname(path));
    if(!dir.isDirectory()||dir.uid!==process.getuid()||(dir.mode&0o022)!==0)
        throw new Error('Diretório do socket inseguro.');
    // Never unlink an unknown socket. systemd removes RuntimeDirectory on stop.
    if(fs.existsSync(path))throw new Error('Socket já existente.');
    const pool=new Pool({...agentDatabaseConfig({
        MKM_DEPLOYMENT_PROFILE:explicit,
        WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_MONITOR_DB_SOCKET,
        WIREGUARD_AGENT_DB_NAME:process.env.MKM_MONITOR_DB_NAME,
        WIREGUARD_AGENT_DB_PORT:process.env.MKM_MONITOR_DB_PORT
    }),user:profile.monitorRole,max:4,statement_timeout:2500,
        application_name:'mkm-monitor-transport'});
    pool.on('error',()=>console.error('Canal de monitoramento: conexão perdida.'));
    const broker=createMonitorBroker({profile:profile.name,authorize:createAuthorization(pool,{profile:profile.name,activationEnabled:process.env.MKM_ACTIVATION_ENABLED==='1'})});
    let owned=false,closing=false;
    async function stop(){
        if(closing)return;closing=true;
        broker.close();
        if(owned){try{fs.unlinkSync(path);}catch{}}
        await pool.end();
    }
    broker.server.on('error',()=>{console.error('Canal de monitoramento: falha no socket.');process.exitCode=1;void stop();});
    process.once('SIGTERM',()=>void stop());
    process.once('SIGINT',()=>void stop());
    process.umask(0o117);
    broker.server.listen(path,()=>{
        owned=true;
        fs.chmodSync(path,0o660);
        console.log('Canal de monitoramento pronto.');
    });
}
main().catch(()=>{console.error('Canal de monitoramento: inicialização recusada.');process.exitCode=1;});
