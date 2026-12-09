const {Pool}=require('pg');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {validateId}=require('../src/modules/provisioning/provisioningValidation');
const {runCertificateProbe}=require('../src/modules/maintenance/maintenanceCertificateProbe');
async function main(){
    if(process.env.MKM_MAINTENANCE_ENABLED!=='1'||process.env.MKM_MAINTENANCE_CERT_PROBE_ENABLED!=='1'||process.getuid()===0||process.argv.length!==3)throw Error('DISABLED');
    const id=validateId(process.argv[2]);
    const pool=new Pool({...agentDatabaseConfig({WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_MAINTENANCE_DB_SOCKET,WIREGUARD_AGENT_DB_NAME:process.env.MKM_MAINTENANCE_DB_NAME,WIREGUARD_AGENT_DB_PORT:process.env.MKM_MAINTENANCE_DB_PORT}),user:'mkm_maintenance',application_name:'mkm-maintenance-cert-probe'});
    pool.on('error',()=>console.error('Maintenance: conexao perdida.'));
    try{console.log(JSON.stringify(await runCertificateProbe(pool,{id,keyDirectory:process.env.MKM_MAINTENANCE_KEYS_DIR,enabled:true,log:console.log})));}
    finally{await pool.end();}
}
main().catch(()=>{console.error('Maintenance: CERT_PROBE_FAILED; preserve objetos para revisao local');process.exitCode=1;});
