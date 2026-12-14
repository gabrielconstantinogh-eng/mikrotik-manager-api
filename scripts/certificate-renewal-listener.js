const {Pool}=require('pg');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {startupErrorCode}=require('../src/modules/bootstrap/bootstrapRuntime');
const {assertRenewalNamespace}=require('../src/modules/certificates/renewalRuntime');
const {createRenewalApp}=require('../src/modules/certificates/renewalApp');
const {deploymentProfile}=require('../src/config/deploymentProfile');
async function main(){
    if(process.env.MKM_RENEWAL_LISTENER_ENABLED!=='1')return;
    const explicit=process.env.MKM_DEPLOYMENT_PROFILE;
    const profile=deploymentProfile(explicit ?? 'lab');
    if(explicit===undefined && process.env.MKM_RENEWAL_DB_NAME==='mikrotik_manager')throw Error('PROFILE_REQUIRED');
    assertRenewalNamespace(undefined,profile.name);
    const pool=new Pool({...agentDatabaseConfig({
        MKM_DEPLOYMENT_PROFILE:explicit,
        WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_RENEWAL_DB_SOCKET,
        WIREGUARD_AGENT_DB_NAME:process.env.MKM_RENEWAL_DB_NAME,
        WIREGUARD_AGENT_DB_PORT:process.env.MKM_RENEWAL_DB_PORT
    }),user:profile.renewalRole,max:2,statement_timeout:6000,
        application_name:'mkm-certificate-renewal'});
    pool.on('error',()=>console.error('Renewal listener: conexão perdida.'));
    let app,closing;
    const close=()=>closing??=(async()=>{
        const deadline=setTimeout(()=>process.exit(1),8000);
        try{if(app)await app.close();}finally{
            try{await pool.end();}finally{clearTimeout(deadline);}
        }
    })();
    const stop=()=>void close().catch(()=>{console.error('Renewal listener: falha no encerramento.');process.exitCode=1;});
    try{
        app=await createRenewalApp({pool,enabled:true,profile:profile.name});
        process.once('SIGTERM',stop);process.once('SIGINT',stop);
        await app.listen({host:profile.source,port:8788});
        console.log('Renewal listener pronto.');
    }catch(error){await close();throw error;}
}
main().catch(error=>{console.error('Renewal listener: '+startupErrorCode(error));process.exitCode=1;});
