const {createProofApp}=require('../src/modules/bootstrap/bootstrapProofApp');
const {assertBootstrapNamespace,startupErrorCode}=require('../src/modules/bootstrap/bootstrapRuntime');
const {createDeliveryService}=require('../src/modules/bootstrap/certificateDelivery');
const {createEnrollmentProof}=require('../src/modules/maintenance/enrollmentProof');
const {Pool}=require('pg');
const {deploymentProfile}=require('../src/config/deploymentProfile');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
async function main(){
    if(process.env.MKM_BOOTSTRAP_PROOF_ENABLED!=='1')return;
    // Never bind to the legacy hub even if it has the same IP.
    const explicit=process.env.MKM_DEPLOYMENT_PROFILE;
    const profile=deploymentProfile(explicit ?? 'lab');
    if(explicit===undefined && process.env.MKM_BOOTSTRAP_DB_NAME==='mikrotik_manager')throw Error('PROFILE_REQUIRED');
    assertBootstrapNamespace(undefined,profile.name);
    const pool=new Pool({...agentDatabaseConfig({
        MKM_DEPLOYMENT_PROFILE:explicit,
        WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_BOOTSTRAP_DB_SOCKET,
        WIREGUARD_AGENT_DB_NAME:process.env.MKM_BOOTSTRAP_DB_NAME,
        WIREGUARD_AGENT_DB_PORT:process.env.MKM_BOOTSTRAP_DB_PORT
    }),user:profile.name==='primary'?'mkm_primary_proof':'mkm_bootstrap_proof',max:2,statement_timeout:3000});
    pool.on('error',()=>{console.error('Bootstrap proof: DB indisponível.');});
    const app=await createProofApp({pool,delivery:process.env.MKM_BOOTSTRAP_DELIVERY_ENABLED==='1'?createDeliveryService(pool):null,enrollment:process.env.MKM_ENROLLMENT_ENABLED==='1'?createEnrollmentProof(pool):null});
    let closing;
    function close(){
        if(closing)return closing;
        closing=(async()=>{
            // A stuck shutdown must be visible, never a successful stop.
            const deadline=setTimeout(()=>{
                console.error('Bootstrap proof: encerramento excedeu o prazo.');
                process.exit(1);
            },8000);
            try{await app.close();await pool.end();}
            finally{clearTimeout(deadline);}
        })();
        return closing;
    }
    const onSignal=()=>{void close().catch(()=>{
        console.error('Bootstrap proof: falha no encerramento.');
        process.exit(1);
    });};
    process.once('SIGTERM',onSignal);process.once('SIGINT',onSignal);
    try{await app.listen({host:profile.source,port:8787});console.log('Bootstrap proof pronto.');}
    catch(e){await close();throw e;}
}
main().catch(error=>{
    console.error('Bootstrap proof: inicialização recusada. Código:',startupErrorCode(error));
    process.exitCode=1;
});
