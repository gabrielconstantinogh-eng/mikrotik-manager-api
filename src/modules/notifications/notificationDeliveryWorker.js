'use strict';
// The worker is NOT registered with any runtime or systemd service.
// Delivery adapters are injected by an explicit future opt-in. No endpoint,
// credential, event body or provider integration exists in stage 12.3.
function createNotificationWorker({repository,deliver,enabled=false}={}){
 if(enabled!==true)return Object.freeze({
  runOnce:async()=>({status:'disabled'})
 });
 if(!repository||['claimNext','acknowledge','reject'].some(
   k=>typeof repository[k]!=='function')||typeof deliver!=='function')
  throw Error('Worker dependencies not configured');

 async function runOnce(){
  const claim=await repository.claimNext();
  if(!claim)return {status:'idle'};
  // The adapter resolves the opaque recipient inside its own authorized
  // boundary. Never copy the lease token into an external provider request.
  const payload=Object.freeze({
   eventId:claim.eventId,eventAction:claim.eventAction,
   channel:claim.channel,recipientRef:claim.recipientRef
  });
  let outcome='unknown';
  try{
   const result=await deliver(payload);
   if(result&&typeof result==='object'&&[
    'delivered','temporary_failure','rate_limited','permanent_failure'
   ].includes(result.outcome)) outcome=result.outcome;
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
  const result=await repository.reject({...key,errorCode:code});
  return {status:result?.status??'lease_lost'};
 }
 return Object.freeze({runOnce});
}
module.exports={createNotificationWorker};
