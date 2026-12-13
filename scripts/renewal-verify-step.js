const {Pool}=require('pg');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {validateId}=require('../src/modules/provisioning/provisioningValidation');
const {createRenewalConfirmation}=require('../src/modules/certificates/renewalConfirmation');
const {verifyDue}=require('../src/modules/maintenance/renewalScheduling');
const {deploymentProfile}=require('../src/config/deploymentProfile');
async function main(){
 if(process.env.MKM_RENEWAL_VERIFY_ENABLED!=='1'||process.getuid()===0||process.argv.length!==3)throw Error('DISABLED');
 const explicit=process.env.MKM_DEPLOYMENT_PROFILE;
 const profile=deploymentProfile(explicit ?? 'lab');
 if(explicit===undefined&&process.env.MKM_VERIFY_DB_NAME==='mikrotik_manager')throw Error('PROFILE_REQUIRED');
 const key=process.env.EQUIPMENT_ENCRYPTION_KEY;
 if(typeof key!=='string'||Buffer.from(key,'base64').length!==32||Buffer.from(key,'base64').toString('base64')!==key){
  console.error('VERIFIER_KEY_CONFIG_INVALID');process.exitCode=1;return;
 }
 const id=validateId(process.argv[2]);
 const pool=new Pool({...agentDatabaseConfig({MKM_DEPLOYMENT_PROFILE:explicit,WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_VERIFY_DB_SOCKET,WIREGUARD_AGENT_DB_NAME:process.env.MKM_VERIFY_DB_NAME,WIREGUARD_AGENT_DB_PORT:process.env.MKM_VERIFY_DB_PORT}),user:profile.verifyLoginRole,application_name:'mkm-renewal-verify',statement_timeout:8000});
 pool.on('error',()=>console.error('Verifier: pool error'));
 let c;
 try{c=await pool.connect();await c.query('SET ROLE '+profile.verifierRole);
 const result=await verifyDue(c,id,{enabled:true,createConfirmation:(db,options)=>createRenewalConfirmation(db,{...options,profile:profile.name,onDiagnostic:phase=>console.error('VERIFIER_'+phase)})});console.log(JSON.stringify(result));
 if(['verification_failed','ineligible'].includes(result.status))process.exitCode=2;
 }finally{try{if(c)c.release(true);}finally{await pool.end();}}
}
main().catch(()=>{console.error('Verifier: FAILED_OR_UNKNOWN; no rollback');process.exitCode=1;});
