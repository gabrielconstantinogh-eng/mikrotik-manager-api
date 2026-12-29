'use strict';
// Executed only inside the disposable network-none regression container.
// No production entrypoint bypass or real provider credentials.
const fs=require('node:fs'),os=require('node:os');
const {Pool}=require('pg');
const {runtimePlan,ROLES}=require('../../../src/modules/notifications/runtime/runtimePlan');
const {composeWorker}=require('../../../src/modules/notifications/runtime/workerComposition');
const {createEquipmentScope}=require('../../../src/modules/notifications/runtime/equipmentScope');
const {createRecipientVault}=require('../../../src/modules/notifications/recipientVault');
const {createSimulatedProviders}=require('./simulatedProviders');
async function main(){
 const mode=process.argv[2];
 if(process.argv.length!==3||!Object.hasOwn(ROLES,mode)||process.getuid()===0||os.userInfo().username!==ROLES[mode]||
 !fs.existsSync('/.dockerenv')||fs.readFileSync('/tmp/mkm-process-lab-marker','utf8')!=='MKM_DISPOSABLE_PROCESS_LAB_V1\n'||
 fs.readFileSync('/proc/net/route','utf8').trim().split('\n').length!==1)
 throw Error('Isolated worker context required');
 const plan=runtimePlan({mode,enabled:'1'});
 const pool=new Pool({...plan.database,host:'/var/run/postgresql'});
 const controller=new AbortController();
 process.once('SIGTERM',()=>controller.abort());process.once('SIGINT',()=>controller.abort());
 const log=record=>console.log(JSON.stringify(record));
 // pg Pool emits an error for idle sockets terminated during restart.
 // Do not log raw error details or let an unhandled event kill the process.
 pool.on('error',()=>log({event:'pool_error',mode}));
 try{
  const result=await pool.query('SELECT current_user AS role,current_database() AS db,inet_server_addr() IS NULL AS local');
  if(result.rows[0]?.role!==ROLES[mode]||result.rows[0].db!=='mikrotik_manager'||result.rows[0].local!==true)throw Error('Wrong database identity');
  const simulated=createSimulatedProviders({updates:[{update_id:70001}],onAccepted:async x=>{
   log({event:'accepted',...x});
   if(mode==='email'&&fs.existsSync('/tmp/mkm-process-lab/lose-email-ack'))throw Error('Synthetic accepted response lost');
   if(mode==='telegram'&&fs.existsSync('/tmp/mkm-process-lab/hold-telegram')){
    log({event:'held_after_accept',pid:process.pid});
    await new Promise(resolve=>setTimeout(resolve,25000));
   }
  }});
  const vault=createRecipientVault({encryptionKey:Buffer.alloc(32,17),lookupKey:Buffer.alloc(32,23)});
  const scope=['publisher','telegram','email','digest'].includes(mode)?createEquipmentScope(mode):undefined;
  const worker=composeWorker({mode,enabled:'1',pool,scope,credentials:{vault,token:'fixture',botId:'12345',apiKey:'fixture',senderEmail:'sender@example.org'},
   telegramFactory:simulated.telegramFactory,brevoFactory:simulated.brevoFactory,
   report:r=>log({event:'cycle',worker:r.worker,status:r.status,failures:r.failures,metrics:{processed:r.metrics?.processed,duplicates:r.metrics?.duplicates}})});
  fs.writeFileSync('/tmp/mkm-process-lab/'+mode+'.pid',String(process.pid),{mode:0o600});
  log({event:'ready',mode,pid:process.pid});
  const stopped=await worker.run({signal:controller.signal});
  log({event:'exit',mode,pid:process.pid,status:stopped.status,rss:process.memoryUsage().rss,cpu:process.cpuUsage(),counts:simulated.counts()});
  if(stopped.status!=='stopped')throw Error('Unexpected stop');
 }finally{await pool.end();}
}
main().catch(()=>{console.error('MKM_PROCESS_LAB_WORKER_FAILED');process.exitCode=1;});
