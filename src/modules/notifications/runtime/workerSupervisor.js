'use strict';
const {setTimeout:sleep}=require('node:timers/promises');
const STATUSES=new Set(['idle','delivered','queued','leased','dead','expired','lease_lost','completed','pending','skipped_empty','skipped_expired','scope_unavailable','unavailable','polled','busy','backoff','stopped','identity_mismatch','disabled','cancelled','not_due','duplicate']);
function integer(v,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw Error('Invalid worker interval');return v;}
// No implicit timers, network or database connections on import.
// A single task is awaited before the next cycle; do not race DB writes
// against a timer. Underlying adapters/DB must enforce their own deadlines.
function createWorkerSupervisor({name,enabled=false,runOnce,report=()=>{},
 idleMs=2000,activeMs=250,maxBackoffMs=60000,wait=sleep}={}){
 if(typeof name!=='string'||!/^[a-z][a-z0-9-]{0,47}$/.test(name))throw Error('Invalid worker name');
 if(typeof enabled!=='boolean'||typeof runOnce!=='function'||typeof report!=='function'||typeof wait!=='function')
  throw Error('Invalid worker dependencies');
 integer(idleMs,100,60000);integer(activeMs,100,60000);integer(maxBackoffMs,1000,300000);
 let running=false;
 function emit(status,failures=0,metrics){report(Object.freeze({worker:name,status,failures,...(metrics?{metrics}:{})}));}
 async function run({signal}={}){
  if(!signal||typeof signal.aborted!=='boolean'||typeof signal.addEventListener!=='function')throw Error('AbortSignal required');
  if(!enabled)return {status:'disabled'};
  if(running)throw Error('Worker already running');
  running=true;let failures=0;
  try{
   emit('started');
   while(!signal.aborted){
    let result,delay;
    try{
     result=await runOnce({signal});
     if(!STATUSES.has(result?.status))throw Error('Invalid cycle result');
     failures=0;
    }catch{
     if(signal.aborted)break;
     failures=Math.min(failures+1,20);
     emit('cycle_error',failures);
     delay=Math.min(maxBackoffMs,1000*2**Math.min(failures-1,18));
    }
    if(result&&STATUSES.has(result.status)){
     emit(result.status,0,result.summary??result);
     if(result.status==='identity_mismatch'||result.status==='disabled')return {status:result.status};
     if(result.status==='stopped')break;
     if(result.status==='backoff'){
      // Never shorten a valid provider retry-after to the local backoff cap.
      const n=result.retryAfterSeconds;
      delay=Number.isSafeInteger(n)&&n>0?Math.min(n,86400)*1000:maxBackoffMs;
     }else delay=['delivered','completed','queued','polled'].includes(result.status)?activeMs:idleMs;
    }
    if(signal.aborted)break;
    try{await wait(delay,undefined,{signal});}
    catch{if(!signal.aborted)throw Error('Worker wait failed');}
   }
   return {status:'stopped'};
  }finally{running=false;emit('stopped');}
 }
 return Object.freeze({run});
}
module.exports={createWorkerSupervisor};
