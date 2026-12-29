'use strict';
// The worker is NOT registered with any runtime or systemd service.
// Delivery adapters are injected by an explicit future opt-in. No endpoint,
// credential, event body or provider integration exists in stage 12.3.
function createNotificationWorker({repository,deliver,channel,enabled=false,rateLimiter=null}={}){
 if(enabled!==true)return Object.freeze({
  runOnce:async()=>({status:'disabled'})
 });
 if(!['telegram','email'].includes(channel))throw Error('Invalid worker channel');
 if(!repository||['claimNext','acknowledge','reject'].some(
   k=>typeof repository[k]!=='function')||typeof deliver!=='function')
  throw Error('Worker dependencies not configured');
 if(rateLimiter!==null&&(typeof rateLimiter.reserve!=='function'||typeof rateLimiter.pause!=='function'||typeof repository.deferLocal!=='function'))throw Error('Rate limiter not configured');

 async function runOnce(){
  const claim=await repository.claimNext({channel});
  if(!claim)return {status:'idle'};
  // The adapter resolves the opaque recipient inside its own authorized
  // boundary. Never copy the lease token into an external provider request.
  if(claim.channel!==channel)throw Error('Cross-channel claim refused');
  if(claim.digestId!==undefined&&channel!=='email')throw Error('Cross-channel digest refused');
  const payload=Object.freeze(claim.digestId===undefined?{
   eventId:claim.eventId,eventAction:claim.eventAction,
   channel:claim.channel,recipientRef:claim.recipientRef
  }:{digestId:claim.digestId,channel:claim.channel,recipientRef:claim.recipientRef});
  if(rateLimiter!==null){
   const budget=await rateLimiter.reserve({recipientRef:claim.recipientRef});
   if(budget?.allowed!==true){
    const deferred=await repository.deferLocal({id:claim.id,token:claim.leaseToken,retryAfterSeconds:budget.retryAfterSeconds});
    return {status:deferred?.status??'lease_lost'};
   }
  }
  let outcome='unknown',retryAfterSeconds;
  try{
   // Abort after 30 seconds, comfortably below the 60-second lease.
   // Actual provider adapters must honor AbortSignal. A late/ambiguous
   // provider outcome is not automatically assumed successful.
   const controller=new AbortController();
   const timer=setTimeout(()=>controller.abort(),30000);
   let result;
   try{
    result=await Promise.race([
     Promise.resolve().then(()=>deliver(payload,{signal:controller.signal,
      lease:Object.freeze({id:claim.id,token:claim.leaseToken})})),
     new Promise((_,reject)=>controller.signal.addEventListener('abort',
      ()=>reject(Error('Delivery timed out')),{once:true}))
    ]);
   }finally{clearTimeout(timer);}

   if(result&&typeof result==='object'&&[
    'delivered','temporary_failure','rate_limited','permanent_failure'
   ].includes(result.outcome)){
    outcome=result.outcome;
    if(outcome==='rate_limited'&&Number.isSafeInteger(result.retryAfterSeconds)&&
       result.retryAfterSeconds>0)retryAfterSeconds=result.retryAfterSeconds;
   }
  }catch{
   // The provider may have accepted the message before the error. Mark
   // UNKNOWN_OUTCOME, never claim exactly-once external delivery.
   outcome='unknown';
  }
  const key={id:claim.id,token:claim.leaseToken};
  if(outcome==='delivered'){
   const accepted=await repository.acknowledge(key);
   return {status:accepted?'delivered':'lease_lost'};
  }
  const code=outcome==='permanent_failure'?'PROVIDER_REJECTED':
   outcome==='rate_limited'?'RATE_LIMITED':
   outcome==='temporary_failure'?'CHANNEL_UNAVAILABLE':'UNKNOWN_OUTCOME';
  if(outcome==='rate_limited'&&rateLimiter!==null)await rateLimiter.pause(retryAfterSeconds??60);
  const result=await repository.reject({...key,errorCode:code,
   ...(retryAfterSeconds===undefined?{}:{retryAfterSeconds})});
  return {status:result?.status??'lease_lost'};
 }
 return Object.freeze({runOnce});
}
module.exports={createNotificationWorker};
