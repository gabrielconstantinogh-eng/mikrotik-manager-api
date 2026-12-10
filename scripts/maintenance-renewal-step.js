const fs=require('node:fs');
const {X509Certificate}=require('node:crypto');
const {Pool}=require('pg');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {validateId}=require('../src/modules/provisioning/provisioningValidation');
const {assertNamespace}=require('../src/modules/maintenance/maintenanceSsh');
const {createMaintenanceRenewal}=require('../src/modules/maintenance/maintenanceRenewal');
const {cleanConfirmed}=require('../src/modules/maintenance/renewalScheduling');
const {deploymentProfile}=require('../src/config/deploymentProfile');
async function main(){
 if(process.env.MKM_MAINTENANCE_ENABLED!=='1'||process.env.MKM_MAINTENANCE_RENEWAL_ENABLED!=='1'||process.getuid()===0||process.argv.length!==3)throw Error('DISABLED');
 const explicit=process.env.MKM_DEPLOYMENT_PROFILE;
 const profile=deploymentProfile(explicit ?? 'lab');
 if(explicit===undefined&&process.env.MKM_MAINTENANCE_DB_NAME==='mikrotik_manager')throw Error('PROFILE_REQUIRED');
 if(profile.name==='primary'&&process.env.MKM_MAINTENANCE_KEYS_DIR!==profile.maintenanceKeys)throw Error('INVALID_MAINTENANCE_PATH');
 if(profile.name==='primary'&&(process.env.STATE_DIRECTORY!==profile.maintenanceState||process.env.MKM_MAINTENANCE_CA_CERT!==profile.caCertPath))throw Error('INVALID_MAINTENANCE_PATH');
 const id=validateId(process.argv[2]);assertNamespace(undefined,profile.name);
 const ca=new X509Certificate(fs.readFileSync(process.env.MKM_MAINTENANCE_CA_CERT));if(!ca.ca)throw Error('INVALID_CA');
 const pool=new Pool({...agentDatabaseConfig({MKM_DEPLOYMENT_PROFILE:explicit,WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_MAINTENANCE_DB_SOCKET,WIREGUARD_AGENT_DB_NAME:process.env.MKM_MAINTENANCE_DB_NAME,WIREGUARD_AGENT_DB_PORT:process.env.MKM_MAINTENANCE_DB_PORT}),user:profile.maintenanceRole,application_name:'mkm-maintenance-renewal'});
 pool.on('error',()=>console.error('Maintenance: conexao perdida.'));
 try{const result=await createMaintenanceRenewal(pool,{enabled:true,profile:profile.name,switchEnabled:process.env.MKM_MAINTENANCE_SWITCH_ENABLED==='1',keyDirectory:process.env.MKM_MAINTENANCE_KEYS_DIR,stateDirectory:process.env.STATE_DIRECTORY,ca}).step(id);console.log(JSON.stringify(result));if(['denied','rejected'].includes(result.status))process.exitCode=2;else { const removed=await cleanConfirmed(pool,id,process.env.STATE_DIRECTORY); if(removed)console.log(JSON.stringify({confirmedJournalsRemoved:removed})); }}
 finally{await pool.end();}
}
main().catch(()=>{console.error('Maintenance: RENEWAL_STEP_FAILED; preserve journal e objetos; revisar antes de repetir');process.exitCode=1;});
