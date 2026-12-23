'use strict';
const {id}=require('../recipientVault');
const {formatEmailNotification}=require('./emailMessageFormatter');
function leaseGuard(lease){
 id(lease?.id,'deliveryId');
 if(typeof lease.token!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(lease.token))
  throw Error('Invalid email lease');
}
async function sendBrevo(brevo,message){
 try{
  const result=await brevo.sendMessage(message);
  return {outcome:result?.status==='accepted'?'delivered':'unknown'};
 }catch(e){
  if(e?.code==='RATE_LIMITED')return {outcome:'rate_limited',...(Number.isSafeInteger(e.retryAfter)&&e.retryAfter>0?{retryAfterSeconds:e.retryAfter}:{})};
  if(e?.code==='INVALID_CREDENTIALS_OR_PERMISSION'||e?.code==='REQUEST_REJECTED')return {outcome:'temporary_failure'};
  return {outcome:'unknown'};
 }
}
function createEmailDeliveryAdapter({db,vault,brevo,authorizeEquipment}={}){
 if(!db||typeof db.query!=='function'||!vault||typeof vault.open!=='function'||
 !brevo||typeof brevo.sendMessage!=='function'||typeof authorizeEquipment!=='function')throw Error('Email delivery dependencies required');
 return async function deliver(payload,{signal,lease}={}){
  if(payload?.channel!=='email'||!['opened','resolved','occurred'].includes(payload.eventAction))throw Error('Invalid email payload');
  id(payload.eventId,'eventId');id(payload.recipientRef,'recipientRef');leaseGuard(lease);
  if(signal?.aborted)return {outcome:'temporary_failure'};
  const result=await db.query(`
   SELECT r.user_id::text,r.destination_ciphertext,r.destination_nonce,r.destination_tag,
    e.id::text AS event_id,e.equipment_id::text,e.interface_id::text,e.event_type,e.severity,e.started_at,
    CASE WHEN o.event_action='resolved' THEN e.resolved_at ELSE e.started_at END AS occurred_at
   FROM public.notification_outbox o
   JOIN public.notification_recipients r ON r.id=o.recipient_id AND r.channel='email' AND r.status='verified' AND r.enabled
   JOIN public.users u ON u.id=r.user_id AND u.is_active
   JOIN public.notification_email_preferences p ON p.recipient_id=r.id AND p.urgent_enabled
   JOIN public.monitoring_events e ON e.id=o.event_id
   WHERE o.id=$1::bigint AND o.lease_token=$2::uuid AND o.channel='email' AND o.status='leased'
    AND o.lease_until>statement_timestamp() AND o.expires_at>statement_timestamp()
    AND o.event_id=$3::bigint AND o.event_action=$4 AND o.recipient_id=$5::bigint
  `,[lease.id,lease.token,payload.eventId,payload.eventAction,payload.recipientRef]);
  const row=result.rows[0];
  if(result.rows.length!==1||(await authorizeEquipment(db,{recipientId:payload.recipientRef,equipmentId:row.equipment_id}))!==true)
   return {outcome:'permanent_failure'};
  let message;
  try{
   const to=vault.open({userId:row.user_id,channel:'email',ciphertext:row.destination_ciphertext,
    nonce:row.destination_nonce,tag:row.destination_tag});
   message={to,...formatEmailNotification({eventId:row.event_id,equipmentId:row.equipment_id,interfaceId:row.interface_id,
    eventType:row.event_type,eventAction:payload.eventAction,severity:row.severity,occurredAt:row.occurred_at,startedAt:row.started_at}),signal};
  }catch{return {outcome:'permanent_failure'};}
  if(signal?.aborted)return {outcome:'temporary_failure'};
  return sendBrevo(brevo,message);
 };
}
module.exports={createEmailDeliveryAdapter,sendBrevo,leaseGuard};
