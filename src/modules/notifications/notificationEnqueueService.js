'use strict';
const {buildNotificationIntent}=require('./notificationIntent');
const {decideNotification,DEFAULT_COOLDOWN_MS}=require('./notificationPolicy');
const {insertIntent}=require('./notificationOutboxRepository');

const POINT=new Set(['wan_failover','wan_failback','wan_connectivity_restored']);
function validClock(nowMs){
 if(!Number.isSafeInteger(nowMs)||nowMs<=0)throw Error('Invalid clock');
 return nowMs;
}
function validPrevious(result){
 if(!result||!Array.isArray(result.rows)||result.rows.length>1)
  throw Error('Invalid previous delivery result');
 return result.rows[0]??null;
}

// Called by a future trusted event publisher INSIDE its existing transaction.
// An advisory transaction lock serializes cooldown checks across workers.
// Recipient binding and alert configuration are not yet implemented: no
// production caller is registered and migration 041 denies all app writes.
async function enqueueEligibleNotification(client,{
 eventId,eventAction,channel,recipientRef,
 recipientVerified=false,alertsEnabled=false,
 pathVerified=false,routeScopeVerified=false,
 silencedUntil=null,nowMs=Date.now(),cooldownMs=DEFAULT_COOLDOWN_MS,contracts=null
}={}){
 const intent=buildNotificationIntent({eventId,eventAction,channel,recipientRef});
 validClock(nowMs);
 if(!client||typeof client.query!=='function')throw Error('Transactional client required');
 if(recipientVerified!==true||alertsEnabled!==true)
  return {status:'suppressed',reason:'delivery_not_authorized'};

 // PostgreSQL rejects SAVEPOINT outside an explicit transaction.
 // The caller must keep the same transaction open through incident insert,
 // cooldown serialization and notification insert.
 await client.query('SAVEPOINT mkm_notification_transaction_required');
 await client.query('RELEASE SAVEPOINT mkm_notification_transaction_required');

 const events=contracts?await contracts.lockEvent(client,intent.eventId):await client.query(`
  SELECT e.id::text,e.equipment_id::text,e.event_type,e.severity,
         e.started_at,e.resolved_at,s.status AS management_status,
         s.last_check_at
  FROM public.monitoring_events e
  JOIN public.monitoring_settings s ON s.equipment_id=e.equipment_id
    AND s.enabled=TRUE
  WHERE e.id=$1::bigint
  FOR SHARE OF e,s
 `,[intent.eventId]);
 if(events.rows.length!==1)return {status:'suppressed',reason:'event_not_eligible'};
 const e=events.rows[0];
 const isPoint=POINT.has(e.event_type);
 if((isPoint && (eventAction!=='occurred'||e.resolved_at===null))||
    (!isPoint && eventAction==='occurred')||
    (!isPoint && eventAction==='opened' && e.resolved_at!==null)||
    (!isPoint && eventAction==='resolved' && e.resolved_at===null))
  return {status:'suppressed',reason:'event_transition_not_current'};

 // Do not publish delayed/replayed transitions as if they were new.
 // Recovery uses its own confirmed timestamp; it may legitimately resolve
 // an incident that began days earlier.
 const effectiveAt=new Date(eventAction==='resolved'?
  e.resolved_at:e.started_at).getTime();
 const ageOfEvent=nowMs-effectiveAt;
 if(!Number.isFinite(ageOfEvent)||ageOfEvent<0||ageOfEvent>300000)
  return {status:'suppressed',reason:'event_stale_or_future'};

 const checkAt=new Date(e.last_check_at).getTime();
 const age=nowMs-checkAt;
 const managementState=e.management_status==='online' &&
   Number.isFinite(age)&&age>=0&&age<=60000?'online':'unknown';

 // Lock scope is equipment + event kind + recipient + channel. Collisions
 // merely serialize unrelated requests; they do not coalesce event identities.
 const scope=JSON.stringify(['outbox-cooldown-v1',e.equipment_id,
  e.event_type,channel,recipientRef]);
 await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))',[scope]);

 const last=validPrevious(await client.query(`
  SELECT o.created_at AS "createdAt",prev.severity
  FROM public.notification_outbox o
  JOIN public.monitoring_events prev ON prev.id=o.event_id
  WHERE prev.equipment_id=$1::bigint AND prev.event_type=$2
    AND o.channel=$3 AND o.recipient_ref=$4
    AND o.event_action IN ('opened','occurred')
    AND o.status IN ('queued','leased','delivered','dead')
  ORDER BY o.created_at DESC,o.id DESC LIMIT 1
 `,[e.equipment_id,e.event_type,channel,recipientRef]));

 const decision=decideNotification({
  eventType:e.event_type,eventAction,severity:e.severity,
  recipientVerified,alertsEnabled,managementState,
  pathVerified,routeScopeVerified,silencedUntil,previous:last,
  nowMs,cooldownMs
 });
 if(!decision.enqueue)return {status:'suppressed',reason:decision.reason};

 const expiresAt=new Date(nowMs+24*60*60*1000).toISOString();
 const id=await (contracts?contracts.insertIntent:insertIntent)(client,{...intent,expiresAt});
 return id?{status:'enqueued',id}:{status:'duplicate'};
}
module.exports={enqueueEligibleNotification};
