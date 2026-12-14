const {Pool}=require('pg');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {validateId}=require('../src/modules/provisioning/provisioningValidation');
const {createMaintenanceSsh,assertNamespace}=require('../src/modules/maintenance/maintenanceSsh');
const {deploymentProfile}=require('../src/config/deploymentProfile');
async function main(){
    if(process.env.MKM_MAINTENANCE_ENABLED!=='1')throw Error('DISABLED');
    if(process.getuid()===0||process.argv.length!==3)throw Error('INVALID_RUNTIME');
    const explicit=process.env.MKM_DEPLOYMENT_PROFILE;
 const profile=deploymentProfile(explicit ?? 'lab');
 if(explicit===undefined&&process.env.MKM_MAINTENANCE_DB_NAME==='mikrotik_manager')throw Error('PROFILE_REQUIRED');
 if(profile.name==='primary'&&process.env.MKM_MAINTENANCE_KEYS_DIR!==profile.maintenanceKeys)throw Error('INVALID_MAINTENANCE_PATH');
 
 const id=validateId(process.argv[2]);assertNamespace(undefined,profile.name);
    const pool=new Pool({...agentDatabaseConfig({MKM_DEPLOYMENT_PROFILE:explicit,WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_MAINTENANCE_DB_SOCKET,WIREGUARD_AGENT_DB_NAME:process.env.MKM_MAINTENANCE_DB_NAME,WIREGUARD_AGENT_DB_PORT:process.env.MKM_MAINTENANCE_DB_PORT}),user:profile.maintenanceRole,application_name:'mkm-maintenance'});
    pool.on('error',()=>console.error('Maintenance: conexao perdida.'));
    try{
        const result=await createMaintenanceSsh(pool,{enabled:true,profile:profile.name,keyDirectory:process.env.MKM_MAINTENANCE_KEYS_DIR}).probe(id);
        console.log(JSON.stringify(result));if(result.status!=='ok')process.exitCode=2;
    }finally{await pool.end();}
}
main().catch(()=>{console.error('Maintenance: PROBE_FAILED');process.exitCode=1;});
