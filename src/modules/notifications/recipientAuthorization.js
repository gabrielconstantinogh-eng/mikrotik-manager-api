'use strict';
const {id,channelName}=require('./recipientVault');
const {enqueueEligibleNotification}=require('./notificationEnqueueService');

// Checked against persisted server-side state, not booleans from a client.
// The caller holds a transaction; the lock serializes revocation and enqueue.
async function authorizedRecipient(client,{recipientRef,channel}={}){
 id(recipientRef,'recipientRef');channelName(channel);
 if(!client||typeof client.query!=='function')throw Error('Database required');
 const result=await client.query(`
  SELECT r.id::text AS id
  FROM public.notification_recipients r
  JOIN public.users u ON u.id=r.user_id AND u.is_active=TRUE
  WHERE r.id=$1::bigint AND r.channel=$2
    AND r.status='verified' AND r.enabled=TRUE
  FOR SHARE OF r,u
 `,[recipientRef,channel]);
 return result.rows.length===1;
}

// This is the ONLY intended future publisher entry point. No router events
// are subscribed yet, and no application DB role has rights on these tables.
// Extra recipientVerified/alertsEnabled in args are discarded.
async function enqueueForVerifiedRecipient(client,args={}){
 const {eventId,eventAction,channel,recipientRef,
  pathVerified=false,routeScopeVerified=false,
  silencedUntil=null,nowMs=Date.now(),cooldownMs,contracts=null}=args;
 if(!client||typeof client.query!=='function')throw Error('Database required');
 await client.query('SAVEPOINT mkm_recipient_delivery_transaction_required');
 await client.query('RELEASE SAVEPOINT mkm_recipient_delivery_transaction_required');
 if(!await (contracts?contracts.lockRecipient(client,{recipientId:recipientRef,channel}):authorizedRecipient(client,{recipientRef,channel})))
  return {status:'suppressed',reason:'recipient_not_verified_or_disabled'};
 return enqueueEligibleNotification(client,{
  eventId,eventAction,channel,recipientRef,
  recipientVerified:true,alertsEnabled:true,
  pathVerified,routeScopeVerified,silencedUntil,nowMs,cooldownMs,contracts
 });
}
module.exports={authorizedRecipient,enqueueForVerifiedRecipient};
