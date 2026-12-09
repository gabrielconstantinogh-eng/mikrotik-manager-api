const {Pool}=require('pg');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {validateId}=require('../src/modules/provisioning/provisioningValidation');
const {createRenewalConfirmation}=require('../src/modules/certificates/renewalConfirmation');
const {verifyDue}=require('../src/modules/maintenance/renewalScheduling');
async function main(){
 if(process.env.MKM_RENEWAL_VERIFY_ENABLED!=='1'||process.getuid()===0||process.argv.length!==3)throw Error('DISABLED');
 const id=validateId(process.argv[2]);
 const pool=new Pool({...agentDatabaseConfig({WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_VERIFY_DB_SOCKET,WIREGUARD_AGENT_DB_NAME:process.env.MKM_VERIFY_DB_NAME,WIREGUARD_AGENT_DB_PORT:process.env.MKM_VERIFY_DB_PORT}),user:'mkm_renewal_verify',application_name:'mkm-renewal-verify',statement_timeout:8000});
 pool.on('error',()=>console.error('Verifier: pool error'));
 let c;
 try{c=await pool.connect();await c.query('SET ROLE mkm_certificate_verifier');
 const result=await verifyDue(c,id,{enabled:true,createConfirmation:createRenewalConfirmation});console.log(JSON.stringify(result));
 if(['verification_failed','ineligible'].includes(result.status))process.exitCode=2;
 }finally{try{if(c)c.release(true);}finally{await pool.end();}}
}
main().catch(()=>{console.error('Verifier: FAILED_OR_UNKNOWN; no rollback');process.exitCode=1;});
