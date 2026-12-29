'use strict';
const outbox=require('../notificationOutboxRepository');
const digest=require('../digest/digestOutboxRepository');
const STAGES=Object.freeze(['expire-inbox','buckets','receipts','proofs','recurrence','ledger','snapshots','outbox','digests','inbox']);
function createNotificationMaintenance({pool,enabled=false}={}){
 if(enabled!==true)return Object.freeze({runOnce:async()=>({status:'disabled'})});
 if(typeof pool?.query!=='function')throw Error('Maintenance database required');
 async function runOnce({signal}={}){
  if(signal?.aborted)return {status:'stopped'};
  const summary={outboxReconciled:await outbox.sweep(pool)};
  if(signal?.aborted)return {status:'stopped'};
  summary.digestReconciled=await digest.sweep(pool);
  // Each bounded statement commits separately. No global long transaction,
  // no provider requests, no vacuum/full table rewrites.
  for(const stage of STAGES){
   if(signal?.aborted)return {status:'stopped'};
   const result=await pool.query('SELECT public.mkm_notification_maintenance($1::text) AS affected',[stage]);
   const n=result.rows?.[0]?.affected;
   if(result.rows?.length!==1||!Number.isSafeInteger(n)||n<0||n>100)
    throw Error('Invalid maintenance result');
   summary[stage]=n;
  }
  return {status:'completed',summary};
 }
 return Object.freeze({runOnce});
}
module.exports={createNotificationMaintenance,STAGES};
