'use strict';
const {id}=require('../recipientVault');
const {leaseGuard,sendBrevo}=require('../email/emailDeliveryAdapter');
const {formatDigest}=require('./digestFormatter');
function createDigestDeliveryAdapter({db,vault,brevo,resolveScope}={}){
 if(!db||typeof db.query!=='function'||!vault||typeof vault.open!=='function'||
 !brevo||typeof brevo.sendMessage!=='function'||typeof resolveScope!=='function')throw Error('Digest delivery dependencies required');
 return async function deliver(payload,{lease,signal}={}){
  if(payload?.channel!=='email')throw Error('Invalid digest channel');
  id(payload.digestId,'digestId');id(payload.recipientRef,'recipientRef');leaseGuard(lease);
  if(payload.digestId!==lease.id)throw Error('Digest lease mismatch');
  if(signal?.aborted)return {outcome:'temporary_failure'};
  const result=await db.query(`
   SELECT d.snapshot,d.window_start,d.window_end,r.user_id::text,r.destination_ciphertext,r.destination_nonce,r.destination_tag
   FROM public.notification_digest_runs d
   JOIN public.notification_recipients r ON r.id=d.recipient_id AND r.channel='email' AND r.status='verified' AND r.enabled
   JOIN public.users u ON u.id=r.user_id AND u.is_active
   JOIN public.notification_email_preferences p ON p.recipient_id=r.id AND p.digest_enabled
   WHERE d.id=$1::bigint AND d.recipient_id=$2::bigint AND d.status='leased' AND d.lease_token=$3::uuid
    AND d.lease_until>statement_timestamp() AND d.window_end+interval '48 hours'>statement_timestamp()
  `,[payload.digestId,payload.recipientRef,lease.token]);
  if(result.rows.length!==1)return {outcome:'permanent_failure'};
  const row=result.rows[0];
  const scope=await resolveScope(db,{recipientId:payload.recipientRef,from:row.window_start,to:row.window_end});
  if((row.snapshot?.coverage==='recorded_events_only'?scope?.recordedHistoryComplete!==true:scope?.historyComplete!==true)||!Array.isArray(scope.equipmentIds))return {outcome:'temporary_failure'};
  let message;
  try{
   const allowed=new Set(scope.equipmentIds.map(x=>id(x,'equipmentId')));
   if(!Array.isArray(row.snapshot?.groups)||row.snapshot.groups.some(g=>!allowed.has(g.equipmentId)))
    return {outcome:'permanent_failure'};
   const to=vault.open({userId:row.user_id,channel:'email',ciphertext:row.destination_ciphertext,nonce:row.destination_nonce,tag:row.destination_tag});
   message={to,...formatDigest(row.snapshot),signal};
  }catch{return {outcome:'permanent_failure'};}
  if(signal?.aborted)return {outcome:'temporary_failure'};
  return sendBrevo(brevo,message);
 };
}
module.exports={createDigestDeliveryAdapter};
