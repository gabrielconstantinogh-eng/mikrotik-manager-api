// Dedicated local verifier. Never use API credentials or expose to HTTP.
const {Pool}=require('pg');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {decryptPassword}=require('../src/shared/security/credentialEncryptionService');
const {RouterOSRestClient}=require('../src/integrations/routeros/routerosRestClient');
const {validateId}=require('../src/modules/provisioning/provisioningValidation');
const {adopt}=require('../src/modules/provisioning/adoptionVerifier');
async function main(){
 if(process.getuid()===0||process.env.MKM_ADOPTION_ENABLED!=='1'||process.argv.length!==5||process.argv[4]!=='--apply')throw Error('DISABLED');
 const id=validateId(process.argv[2]),actor=validateId(process.argv[3]);
 const pool=new Pool({...agentDatabaseConfig({WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_ADOPTION_DB_SOCKET,WIREGUARD_AGENT_DB_NAME:process.env.MKM_ADOPTION_DB_NAME,WIREGUARD_AGENT_DB_PORT:process.env.MKM_ADOPTION_DB_PORT}),user:'mkm_adoption_verify',max:1,statement_timeout:8000,application_name:'mkm-adoption-verify'});
 pool.on('error',()=>console.error('Adoption: pool error'));
 try{const result=await adopt(pool,id,actor,{enabled:true,decrypt:decryptPassword,createClient:c=>new RouterOSRestClient(c)});console.log(JSON.stringify(result));if(result.status!=='adopted')process.exitCode=2;}finally{await pool.end();}
}
main().catch(()=>{console.error('Adoption: FAILED_OR_UNKNOWN; inspect receipt before retry');process.exitCode=1;});
