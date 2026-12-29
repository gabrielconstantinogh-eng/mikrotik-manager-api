'use strict';
const {id}=require('../recipientVault');
const {formatTelegramNotification}=require('./telegramMessageFormatter');

// Internal worker only. The delivery lease is never sent to Telegram.
// Read the event and destination from the same authorized, live lease;
// never trust provider destinations or rendered text from callers.
function createTelegramDeliveryAdapter({db,vault,telegram,authorizeEquipment=null}={}){
 if(!db||typeof db.query!=='function'||!vault||typeof vault.open!=='function'||
    !telegram||typeof telegram.sendMessage!=='function'||(authorizeEquipment!==null&&typeof authorizeEquipment!=='function'))
  throw Error('Telegram delivery dependencies required');
 async function deliver(payload,{signal,lease}={}){
  if(payload?.channel!=='telegram')throw Error('Invalid delivery channel');
  id(payload.eventId,'eventId');id(payload.recipientRef,'recipientRef');
  id(lease?.id,'deliveryId');
  if(typeof lease.token!=='string'||
     !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(lease.token))
   throw Error('Invalid delivery lease');
  if(!['opened','resolved','occurred'].includes(payload.eventAction))
   throw Error('Invalid event action');
  if(signal?.aborted)return {outcome:'temporary_failure'};
  const result=await db.query(`
   SELECT r.user_id::text AS user_id,r.destination_ciphertext,
    r.destination_nonce,r.destination_tag,
    e.id::text AS event_id,e.equipment_id::text AS equipment_id,
    e.interface_id::text AS interface_id,e.event_type,e.severity,
    CASE WHEN o.event_action='resolved' THEN e.resolved_at
     ELSE e.started_at END AS occurred_at
   FROM public.notification_outbox o
   JOIN public.notification_recipients r ON r.id=o.recipient_id
     AND r.channel=o.channel AND r.status='verified' AND r.enabled=TRUE
   JOIN public.users u ON u.id=r.user_id AND u.is_active=TRUE
   JOIN public.monitoring_events e ON e.id=o.event_id
   WHERE o.id=$1::bigint AND o.lease_token=$2::uuid
     AND o.status='leased' AND o.channel='telegram'
     AND o.lease_until>statement_timestamp()
     AND o.expires_at>statement_timestamp()
     AND o.event_id=$3::bigint AND o.event_action=$4
     AND o.recipient_ref=$5
  `,[lease.id,lease.token,payload.eventId,payload.eventAction,payload.recipientRef]);
  if(result.rows.length!==1)return {outcome:'permanent_failure'};
  const row=result.rows[0];
  if(authorizeEquipment!==null&&(await authorizeEquipment(db,{recipientId:payload.recipientRef,equipmentId:row.equipment_id}))!==true)return {outcome:'permanent_failure'};
  let chatId,text;
  try{
   chatId=vault.open({userId:row.user_id,channel:'telegram',
    ciphertext:row.destination_ciphertext,nonce:row.destination_nonce,
    tag:row.destination_tag});
   if(!/^[1-9][0-9]*$/.test(chatId))throw Error('Invalid private destination');
   text=formatTelegramNotification({
    eventId:row.event_id,equipmentId:row.equipment_id,
    interfaceId:row.interface_id,eventType:row.event_type,
    severity:row.severity,eventAction:payload.eventAction,occurredAt:row.occurred_at
   });
  }catch{return {outcome:'permanent_failure'};}
  if(signal?.aborted)return {outcome:'temporary_failure'};
  // Revocation after the authorized read cannot retract an in-flight send.
  // Never hold a database transaction during external network I/O.
  try{
   await telegram.sendMessage({chatId,text,signal});
   return {outcome:'delivered'};
  }catch(error){
   if(error?.code==='RATE_LIMITED')return {
    outcome:'rate_limited',
    ...(Number.isSafeInteger(error.retryAfter)&&error.retryAfter>0?
     {retryAfterSeconds:error.retryAfter}:{})
   };
   if(error?.code==='FORBIDDEN'||error?.code==='BAD_REQUEST')
    return {outcome:'permanent_failure'};
   if(error?.code==='INVALID_CREDENTIALS'||error?.code==='POLLING_CONFLICT')
    return {outcome:'temporary_failure'};
   return {outcome:'unknown'};
  }
 }
 return deliver;
}
module.exports={createTelegramDeliveryAdapter};
