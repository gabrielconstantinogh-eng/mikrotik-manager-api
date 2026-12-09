const {Pool}=require('pg');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {validateId}=require('../src/modules/provisioning/provisioningValidation');
const {createMaintenanceSsh,assertNamespace}=require('../src/modules/maintenance/maintenanceSsh');
async function main(){
    if(process.env.MKM_MAINTENANCE_ENABLED!=='1')throw Error('DISABLED');
    if(process.getuid()===0||process.argv.length!==3)throw Error('INVALID_RUNTIME');
    const id=validateId(process.argv[2]);assertNamespace();
    const pool=new Pool({...agentDatabaseConfig({WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_MAINTENANCE_DB_SOCKET,WIREGUARD_AGENT_DB_NAME:process.env.MKM_MAINTENANCE_DB_NAME,WIREGUARD_AGENT_DB_PORT:process.env.MKM_MAINTENANCE_DB_PORT}),user:'mkm_maintenance',application_name:'mkm-maintenance'});
    pool.on('error',()=>console.error('Maintenance: conexao perdida.'));
    try{
        const result=await createMaintenanceSsh(pool,{enabled:true,keyDirectory:process.env.MKM_MAINTENANCE_KEYS_DIR}).probe(id);
        console.log(JSON.stringify(result));if(result.status!=='ok')process.exitCode=2;
    }finally{await pool.end();}
}
main().catch(()=>{console.error('Maintenance: PROBE_FAILED');process.exitCode=1;});
