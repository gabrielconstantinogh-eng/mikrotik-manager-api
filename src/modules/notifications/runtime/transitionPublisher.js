'use strict';
const {id}=require('../recipientVault');
const {enqueueForVerifiedRecipient}=require('../recipientAuthorization');
const {createEmailEventPublisher}=require('../email/emailEventPublisher');
const MAX_RECIPIENTS=100;
// Process one immutable transition in a separate transaction from monitoring.
// Existing policy rechecks current state; an opening already resolved is
// suppressed, never fabricated as current. No external network calls.
function createTransitionPublisher({pool,scope,telegramPublish=enqueueForVerifiedRecipient,emailFactory=createEmailEventPublisher,contracts=null}={}){
 if(!pool||typeof pool.connect!=='function'||typeof scope?.listRecipients!=='function'||
 typeof scope?.authorizeEquipment!=='function')throw Error('Publisher scope required');
 const authorize=scope.authorizeEquipment;
 async function runOnce({signal}={}){
  if(signal?.aborted)return {status:'stopped'};
  const c=await pool.connect();let committed=false,destroy=false;
  try{
   await c.query('BEGIN');
   // Serialize publisher transactions globally for ordering and cooldown.
   // Transaction lock releases on rollback or connection loss.
   const lock=await c.query("SELECT pg_try_advisory_xact_lock(hashtextextended('mkm:notification:publisher:v1',0)) AS locked");
   if(lock.rows[0]?.locked!==true){await c.query('COMMIT');committed=true;return {status:'busy'};}
   const selected=contracts?await c.query('SELECT * FROM public.mkm_notify_next_transition()'):await c.query(`
    SELECT id::text,event_id::text,equipment_id::text,interface_id::text,event_action,event_type,
     path_verified,route_scope_verified,captured_at,
     (effective_at<statement_timestamp()-interval '5 minutes') AS stale,
     (effective_at>statement_timestamp()) AS future
    FROM public.notification_transition_inbox WHERE status='pending'
    ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED
   `);
   const t=selected.rows[0];
   if(!t){await c.query('COMMIT');committed=true;return {status:'idle'};}
   id(t.id,'transitionId');id(t.event_id,'eventId');id(t.equipment_id,'equipmentId');
   if(t.future===true)throw Error('Future transition');
   let status='processed';
   if(t.stale===true)status='expired';
   else{
    // Scope resolver must explicitly list approved recipients, not every user.
    // Enforce bounded fanout without silent truncation.
    const recipients=await scope.listRecipients(c,{equipmentId:t.equipment_id,capturedAt:t.captured_at,limit:MAX_RECIPIENTS+1});
    if(!Array.isArray(recipients)||recipients.length>MAX_RECIPIENTS)throw Error('Invalid recipient fanout');
    const unique=new Set();
    const evidence={pathVerified:t.path_verified===true,routeScopeVerified:t.route_scope_verified===true,
     redundancyVerified:false,historyComplete:false};
    const email=emailFactory({authorizeEquipment:authorize,readEvidence:async()=>evidence,contracts});
    for(const recipient of recipients){
     if(signal?.aborted)throw Error('Publisher stopped');
     const recipientId=id(recipient.id,'recipientId');
     if(unique.has(recipientId)||!['telegram','email'].includes(recipient.channel))throw Error('Invalid recipient scope');
     unique.add(recipientId);
     if(await authorize(c,{recipientId,equipmentId:t.equipment_id})!==true)continue;
     if(recipient.channel==='email'){
      await email(c,{eventId:t.event_id,eventAction:t.event_action,recipientId});
     }else{
      await telegramPublish(c,{eventId:t.event_id,eventAction:t.event_action,channel:'telegram',
       recipientRef:recipientId,contracts,pathVerified:evidence.pathVerified,routeScopeVerified:evidence.routeScopeVerified});
     }
    }
   }
   const updated=contracts?await c.query('SELECT public.mkm_notify_finish_transition($1::bigint,$2) AS done',[t.id,status]):await c.query(`
    UPDATE public.notification_transition_inbox SET status=$2,processed_at=statement_timestamp()
    WHERE id=$1::bigint AND status='pending'
   `,[t.id,status]);
   if(contracts?updated.rows[0]?.done!==true:updated.rowCount!==1)throw Error('Transition processing conflict');
   await c.query('COMMIT');committed=true;
   return {status:status==='expired'?'expired':'completed'};
  }finally{
   if(!committed)try{await c.query('ROLLBACK');}catch{destroy=true;}
   c.release(destroy);
  }
 }
 return Object.freeze({runOnce});
}
module.exports={createTransitionPublisher,MAX_RECIPIENTS};
