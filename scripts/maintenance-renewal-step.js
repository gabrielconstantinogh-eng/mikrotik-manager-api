const fs=require('node:fs');
const {X509Certificate}=require('node:crypto');
const {Pool}=require('pg');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {validateId}=require('../src/modules/provisioning/provisioningValidation');
const {assertNamespace}=require('../src/modules/maintenance/maintenanceSsh');
const {createMaintenanceRenewal}=require('../src/modules/maintenance/maintenanceRenewal');
const {cleanConfirmed}=require('../src/modules/maintenance/renewalScheduling');
async function main(){
 if(process.env.MKM_MAINTENANCE_ENABLED!=='1'||process.env.MKM_MAINTENANCE_RENEWAL_ENABLED!=='1'||process.getuid()===0||process.argv.length!==3)throw Error('DISABLED');
 const id=validateId(process.argv[2]);assertNamespace();
 const ca=new X509Certificate(fs.readFileSync(process.env.MKM_MAINTENANCE_CA_CERT));if(!ca.ca)throw Error('INVALID_CA');
 const pool=new Pool({...agentDatabaseConfig({WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_MAINTENANCE_DB_SOCKET,WIREGUARD_AGENT_DB_NAME:process.env.MKM_MAINTENANCE_DB_NAME,WIREGUARD_AGENT_DB_PORT:process.env.MKM_MAINTENANCE_DB_PORT}),user:'mkm_maintenance',application_name:'mkm-maintenance-renewal'});
 pool.on('error',()=>console.error('Maintenance: conexao perdida.'));
 try{const result=await createMaintenanceRenewal(pool,{enabled:true,switchEnabled:process.env.MKM_MAINTENANCE_SWITCH_ENABLED==='1',keyDirectory:process.env.MKM_MAINTENANCE_KEYS_DIR,stateDirectory:process.env.STATE_DIRECTORY,ca}).step(id);console.log(JSON.stringify(result));if(['denied','rejected'].includes(result.status))process.exitCode=2;else { const removed=await cleanConfirmed(pool,id,process.env.STATE_DIRECTORY); if(removed)console.log(JSON.stringify({confirmedJournalsRemoved:removed})); }}
 finally{await pool.end();}
}
main().catch(()=>{console.error('Maintenance: RENEWAL_STEP_FAILED; preserve journal e objetos; revisar antes de repetir');process.exitCode=1;});
