'use strict';
const {runtimePlan,ROLES}=require('./runtimePlan');
const {loadRuntimeCredentials}=require('./runtimeCredentials');
const {composeWorker}=require('./workerComposition');
const {createEquipmentScope}=require('./equipmentScope');
const {createWorkerReporter}=require('./workerObservability');
// Explicit release gate, NOT an environment override. No production scope
// contract yet. Keep every mode blocked until reviewed integrated ACL tests.
const REVIEWED_MODES=Object.freeze([]);
async function runWorkerProcess({mode,enabled='0',directory,identity,signal,
 createPool,write=console.log,scope}={}){
 const plan=runtimePlan({mode,enabled});
 if(!plan.enabled)return {status:'disabled',exitCode:0};
 if(!identity||!Number.isInteger(identity.uid)||identity.uid<=0||
 identity.username!==ROLES[mode])return {status:'identity_mismatch',exitCode:78};
 if(!REVIEWED_MODES.includes(mode))return {status:'deployment_blocked',exitCode:78};
 if(typeof createPool!=='function'||!signal)throw Error('Invalid runtime dependencies');
 const credentials=loadRuntimeCredentials({mode,directory});
 const reporter=createWorkerReporter({mode,write});
 const pool=createPool(plan.database);
 try{
  // Never log idle client error details (may contain credentials or SQL).
  pool.on?.('error',()=>write(JSON.stringify({component:'mkm-notifications',worker:mode,event:'pool_error'})));
  const identityResult=await pool.query("SELECT current_user AS role, current_database() AS database, inet_server_addr() IS NULL AS local_socket");
  const row=identityResult.rows?.[0];
  if(row?.role!==ROLES[mode]||row.database!=='mikrotik_manager'||row.local_socket!==true)
   return {status:'identity_mismatch',exitCode:78};
  const worker=composeWorker({mode,enabled,pool,credentials,telegramStart:mode==='telegram-poll',scope:scope??(['publisher','telegram','email','digest'].includes(mode)?createEquipmentScope(mode):undefined),report:reporter.report});
  const result=await worker.run({signal});
  return {status:result.status,exitCode:result.status==='identity_mismatch'?78:0};
 }finally{reporter.flush();await pool.end();}
}
module.exports={runWorkerProcess,REVIEWED_MODES};
