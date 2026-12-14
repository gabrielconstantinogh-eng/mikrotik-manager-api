const {id}=require('../provisioning/lifecycleOperator');
async function runBatch({readCursor,next,saveCursor,execute}){
 const cursor=await readCursor();if(cursor!=='0')id(cursor);
 const candidate=await next(cursor);
 if(candidate==null)return {status:'idle'};
 const target=id(candidate);
 // Persist cursor before execution to avoid starvation by a repeatedly failing device.
 await saveCursor(target);
 await execute(target);
 return {status:'processed',id:target};
}
// Never relay raw child stdout/stderr, argv, stack traces or error objects.
const statuses=new Set(['idle','pending','csr_required','certificate_ready','staged','awaiting_confirmation','confirmed','already_confirmed','not_ready','verification_failed','ineligible','denied','rejected','disabled']);
const diagnostics=new Set(['VERIFIER_KEY_CONFIG_INVALID','VERIFIER_DECRYPT','VERIFIER_TLS_CLIENT','VERIFIER_TLS_IDENTITY','VERIFIER_TLS_RESOURCES','VERIFIER_STALE_OBSERVATION']);
function safeWorkerReport(stdout='',stderr=''){
 const report=[];
 for(const line of String(stdout).split('\n').slice(0,16)){
  try{
   const value=JSON.parse(line);
   if(statuses.has(value?.status))report.push({status:value.status});
   if(Number.isInteger(value?.confirmedJournalsRemoved)&&value.confirmedJournalsRemoved>=0&&value.confirmedJournalsRemoved<=256)report.push({confirmedJournalsRemoved:value.confirmedJournalsRemoved});
  }catch{}
 }
 for(const line of String(stderr).split('\n').slice(0,16)){
  if(diagnostics.has(line.trim()))report.push({diagnostic:line.trim()});
 }
 return report;
}
module.exports={runBatch,safeWorkerReport};
