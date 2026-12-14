// Trusted operator contract only. Never expose this command to HTTP or
// grant sudo access to the API user. Use separate OS/DB identities.
const {Pool}=require('pg');
const {processCertificateJobs}=require('../src/modules/bootstrap/certificateDelivery');
const {processRenewalJobs}=require('../src/modules/certificates/renewalIssuance');
const {createRenewalPlanner}=require('../src/modules/certificates/renewalPlanner');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {createCertificateSigner}=require('../src/modules/certificates/certificateSigner');
const {createCertificateService}=require('../src/modules/certificates/certificateService');
const {deploymentProfile}=require('../src/config/deploymentProfile');
async function readCsr(){
    const chunks=[];let size=0;
    for await(const chunk of process.stdin){
        size+=chunk.length;
        if(size>8192)throw Error('CSR_TOO_LARGE');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}
async function main(){
    if(process.env.MKM_CERTIFICATE_MANAGER_ENABLED!=='1')throw Error('DISABLED');
    const [action,reservationId,actorId,certificateId,...rest]=process.argv.slice(2);
    if(rest.length||!['issue','revoke','due','bootstrap','renewal','renewal-plan'].includes(action)||
        (action==='issue'&&(!reservationId||!actorId||certificateId))||
        (action==='revoke'&&(!reservationId||!actorId||!certificateId))||
        (['due','bootstrap','renewal','renewal-plan'].includes(action)&&(reservationId||actorId||certificateId)))throw Error('INVALID_ARGS');
    if(action==='renewal'&&process.env.MKM_CERT_RENEWAL_SIGN_ENABLED!=='1')throw Error('DISABLED');
    if(action==='renewal-plan'&&process.env.MKM_CERT_RENEWAL_PLAN_ENABLED!=='1')throw Error('DISABLED');
    const explicit=process.env.MKM_DEPLOYMENT_PROFILE;
    const profile=deploymentProfile(explicit ?? 'lab');
    if(explicit===undefined && process.env.MKM_CERT_DB_NAME==='mikrotik_manager')throw Error('PROFILE_REQUIRED');
    const pool=new Pool({...agentDatabaseConfig({
        MKM_DEPLOYMENT_PROFILE:explicit,
        WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_CERT_DB_SOCKET,
        WIREGUARD_AGENT_DB_NAME:process.env.MKM_CERT_DB_NAME,
        WIREGUARD_AGENT_DB_PORT:process.env.MKM_CERT_DB_PORT
    }),user:profile.certificateRole,max:1,statement_timeout:8000,
        application_name:'mkm-certificate-manager'});
    pool.on('error',()=>console.error('Certificate Manager: conexão perdida.'));
    try{
        const signer=['issue','bootstrap','renewal'].includes(action)?createCertificateSigner({
            profile:profile.name,
            caCertPath:process.env.MKM_CERT_CA_CERT,
            caKeyPath:process.env.MKM_CERT_CA_KEY,
            caFingerprint:process.env.MKM_CERT_CA_FINGERPRINT
        }):null;
        const service=createCertificateService(pool,signer);
        const result=action==='issue'?await service.issue({reservationId,actorId,csr:await readCsr()}):
            action==='revoke'?await service.revoke({reservationId,actorId,certificateId}):
            action==='bootstrap'?await processCertificateJobs(pool,service):
            action==='renewal'?await processRenewalJobs(pool,signer,{enabled:true,profile:profile.name}):
            action==='renewal-plan'?await createRenewalPlanner(pool,{enabled:true}).planDue():await service.due();
        console.log(JSON.stringify(result));
    }finally{await pool.end();}
}
main().catch(error=>{
    // Do not log raw CSR, filesystem paths, key material or DB error details.
    const code=typeof error.code==='string'&&/^[A-Z0-9_]{1,60}$/.test(error.code)?error.code:'CERTIFICATE_MANAGER_ERROR';
    console.error('Certificate Manager: '+code);
    process.exitCode=1;
});
