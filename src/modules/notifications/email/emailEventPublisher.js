'use strict';
const {id}=require('../recipientVault');
const {lockRecipient,readLockedPreferences,timestamp}=require('../digest/digestScheduleRepository');
const {decideEmailNotification}=require('./emailNotificationPolicy');
const {correlateLinkIncidents}=require('../correlation/incidentCorrelationEngine');
const {insertIntent}=require('../notificationOutboxRepository');
const DOWN=new Set(['link_interface_down','link_internet_down']);
const POINT=new Set(['wan_failover','wan_failback','wan_connectivity_restored']);
// Trusted backend only, inside the transaction that persists the event.
// authorizeEquipment and readEvidence must be server-side, never HTTP flags.
// No production caller is registered; scope and evidence wiring is 12.6.
function createEmailEventPublisher({authorizeEquipment,readEvidence,contracts=null}={}){
 if(typeof authorizeEquipment!=='function'||typeof readEvidence!=='function')
  throw Error('Trusted email publisher dependencies required');
 return async function publish(c,{eventId,eventAction,recipientId}={}){
  id(eventId,'eventId');id(recipientId,'recipientId');
  if(!['opened','resolved','occurred'].includes(eventAction))throw Error('Invalid transition');
  await c.query('SAVEPOINT mkm_email_publish_tx');
  await c.query('RELEASE SAVEPOINT mkm_email_publish_tx');
  if(!await (contracts?contracts.lockRecipient(c,{recipientId}):lockRecipient(c,{recipientId})))return {status:'suppressed',reason:'not_authorized'};
  const p=await (contracts?contracts.lockPreferences:readLockedPreferences)(c,recipientId);
  if(!p||(!p.urgent_enabled&&!p.digest_enabled))return {status:'suppressed',reason:'preferences_disabled'};
  const result=contracts?await contracts.lockEvent(c,eventId):await c.query(`
   SELECT e.id::text,e.equipment_id::text,e.interface_id::text,e.event_type,e.severity,
    e.started_at,e.resolved_at,s.status AS management_status,s.last_check_at,
    statement_timestamp() AS now_at
   FROM public.monitoring_events e JOIN public.monitoring_settings s ON s.equipment_id=e.equipment_id AND s.enabled
   WHERE e.id=$1::bigint FOR SHARE OF e,s
  `,[eventId]);
  const e=result.rows[0];
  if(!e||(await authorizeEquipment(c,{recipientId,equipmentId:e.equipment_id}))!==true)
   return {status:'suppressed',reason:'equipment_not_authorized'};
  const point=POINT.has(e.event_type);
  if(point!==(eventAction==='occurred')||
    (eventAction==='opened'&&e.resolved_at!==null)||
    (eventAction!=='opened'&&e.resolved_at===null))
   return {status:'suppressed',reason:'transition_not_current'};
  const now=timestamp(e.now_at).getTime(),effective=timestamp(eventAction==='resolved'?e.resolved_at:e.started_at).getTime();
  if(now-effective<0||now-effective>300000)return {status:'suppressed',reason:'stale_transition'};
  const check=e.last_check_at===null?NaN:timestamp(e.last_check_at).getTime();
  const managementState=e.management_status==='online'&&now-check>=0&&now-check<=60000?'online':'unknown';
  const evidence=await readEvidence(c,{eventId,eventAction,equipmentId:e.equipment_id,interfaceId:e.interface_id});
  const opening=await c.query(`
   SELECT status FROM public.notification_outbox WHERE event_id=$1::bigint AND recipient_id=$2::bigint
    AND channel='email' AND event_action='opened'
  `,[eventId,recipientId]);
  const previous=await c.query(`
   SELECT o.created_at AS "createdAt",v.severity FROM public.notification_outbox o
   JOIN public.monitoring_events v ON v.id=o.event_id
   WHERE o.recipient_id=$1::bigint AND o.channel='email' AND v.equipment_id=$2::bigint
    AND v.event_type=$3 AND o.event_action IN ('opened','occurred') AND o.status IN ('queued','leased','delivered','dead')
   ORDER BY o.created_at DESC,o.id DESC LIMIT 1
  `,[recipientId,e.equipment_id,e.event_type]);
  const input={eventType:e.event_type,eventAction,severity:e.severity,recipientVerified:true,alertsEnabled:true,
   urgentEnabled:p.urgent_enabled,digestEnabled:p.digest_enabled,openingAccepted:opening.rows[0]?.status==='delivered',
   managementState,pathVerified:evidence?.pathVerified===true,routeScopeVerified:evidence?.routeScopeVerified===true,
   redundancyVerified:evidence?.redundancyVerified===true,silencedUntil:evidence?.silencedUntil??null,
   nowMs:now,previous:previous.rows[0]??null};
  // Check base eligibility before historical processing. Cooldown does not
  // remove digest history; invalid evidence never becomes digest content.
  const initial=decideEmailNotification({...input,previous:null,digestEnabled:true});
  if(initial.route==='none')return {status:'suppressed',reason:initial.reason};
  let recurrenceTriggered=false;
  if(eventAction==='opened'&&DOWN.has(e.event_type)&&e.interface_id!==null&&evidence?.historyComplete===true){
   const marker=await c.query(`
    SELECT last_enqueued_at FROM public.notification_email_recurrence_markers
    WHERE recipient_id=$1::bigint AND equipment_id=$2::bigint AND interface_id=$3::bigint
   `,[recipientId,e.equipment_id,e.interface_id]);
   const history=await c.query(`
    SELECT id::text AS "eventId",equipment_id::text AS "equipmentId",interface_id::text AS "interfaceId",
    event_type AS "eventType",started_at AS "startedAt",resolved_at AS "resolvedAt"
    FROM public.monitoring_events WHERE equipment_id=$1::bigint AND interface_id=$2::bigint
    AND (event_type='link_interface_down' OR (event_type='link_internet_down' AND details->'pathVerified'='true'::jsonb))
    AND started_at<=$3::timestamptz AND (resolved_at IS NULL OR resolved_at>=$3::timestamptz-interval '24 hours')
    ORDER BY started_at,id LIMIT 20001
   `,[e.equipment_id,e.interface_id,new Date(now).toISOString()]);
   if(history.rows.length<=20000)recurrenceTriggered=correlateLinkIncidents({equipmentId:e.equipment_id,
    interfaceId:e.interface_id,events:history.rows,asOf:new Date(now),historyComplete:true,
    lastAlertAt:marker.rows[0]?.last_enqueued_at??null}).trigger;
  }
  const decision=decideEmailNotification({...input,recurrenceTriggered});
  if(p.digest_enabled&&contracts){
   if(!await contracts.recordDigest(c,{eventId,eventAction,recipientId}))return {status:'suppressed',reason:'digest_scope_changed'};
  }else if(p.digest_enabled){
   await c.query(`
    INSERT INTO public.notification_email_digest_events(recipient_id,event_id) VALUES($1::bigint,$2::bigint)
    ON CONFLICT DO NOTHING
   `,[recipientId,eventId]);
  }
  if(decision.route!=='immediate')return {status:decision.route==='digest'?'digest_recorded':'suppressed',reason:decision.reason};
  const job=await (contracts?contracts.insertIntent:insertIntent)(c,{eventId,eventAction,channel:'email',recipientRef:recipientId,
   expiresAt:new Date(now+86400000).toISOString()});
  if(!job)return {status:'duplicate'};
  if(recurrenceTriggered){
   await c.query(`
    INSERT INTO public.notification_email_recurrence_markers(recipient_id,equipment_id,interface_id,last_enqueued_at)
    VALUES($1::bigint,$2::bigint,$3::bigint,$4::timestamptz)
    ON CONFLICT(recipient_id,equipment_id,interface_id) DO UPDATE SET last_enqueued_at=EXCLUDED.last_enqueued_at
   `,[recipientId,e.equipment_id,e.interface_id,new Date(now).toISOString()]);
  }
  return {status:'enqueued',id:job,reason:decision.reason};
 };
}
module.exports={createEmailEventPublisher};
