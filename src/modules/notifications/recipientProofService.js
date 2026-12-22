'use strict';
const {createHash,timingSafeEqual}=require('node:crypto');
const {id,channelName}=require('./recipientVault');

function challengeDigest(token){
 if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))
  throw Error('Invalid confirmation challenge');
 const decoded=Buffer.from(token,'base64url');
 if(decoded.length!==32||decoded.toString('base64url')!==token)
  throw Error('Invalid confirmation challenge');
 return createHash('sha256').update(token).digest();
}

// Must be called INSIDE a transaction by a future channel-specific,
// authenticated handler. The challenge must have been delivered through
// the selected provider, NEVER returned to the enrollment API caller.
async function confirmRecipientChallenge(client,{
 recipientId,channel,challenge
}={}){
 id(recipientId,'recipientId');channelName(channel);
 const digest=challengeDigest(challenge);
 if(!client||typeof client.query!=='function')throw Error('Database required');
 await client.query('SAVEPOINT mkm_recipient_proof_transaction_required');
 await client.query('RELEASE SAVEPOINT mkm_recipient_proof_transaction_required');
 const result=await client.query(`
  SELECT r.id::text,r.user_id::text,p.challenge_hash,
   p.failed_attempts,
   (p.expires_at>statement_timestamp()) AS unexpired
  FROM public.notification_recipients r
  JOIN public.notification_recipient_proofs p ON p.recipient_id=r.id
  JOIN public.users u ON u.id=r.user_id AND u.is_active=TRUE
  WHERE r.id=$1::bigint AND r.channel=$2 AND r.status='pending'
    AND p.consumed_at IS NULL
  FOR UPDATE OF r,p
 `,[recipientId,channel]);
 if(result.rows.length!==1)return {status:'not_verifiable'};
 const row=result.rows[0];
 if(row.unexpired!==true||!Number.isSafeInteger(row.failed_attempts)||
    row.failed_attempts>=5)return {status:'not_verifiable'};
 const known=Buffer.from(row.challenge_hash,'hex');
 if(known.length!==32)throw Error('Invalid stored proof digest');
 if(!timingSafeEqual(digest,known)){
  await client.query(`
   UPDATE public.notification_recipient_proofs SET
    failed_attempts=LEAST(5,failed_attempts+1)
   WHERE recipient_id=$1::bigint AND consumed_at IS NULL
  `,[recipientId]);
  return {status:'not_verifiable'};
 }
 const consumed=await client.query(`
  UPDATE public.notification_recipient_proofs SET
   consumed_at=statement_timestamp()
  WHERE recipient_id=$1::bigint AND consumed_at IS NULL
    AND expires_at>statement_timestamp() AND failed_attempts<5
  RETURNING recipient_id::text
 `,[recipientId]);
 if(consumed.rowCount!==1)return {status:'not_verifiable'};
 const verified=await client.query(`
  UPDATE public.notification_recipients SET
   status='verified',verified_at=statement_timestamp(),
   enabled=FALSE,updated_at=statement_timestamp()
  WHERE id=$1::bigint AND status='pending'
  RETURNING id::text
 `,[recipientId]);
 if(verified.rowCount!==1)throw Error('Recipient proof transaction conflict');
 await client.query(`
  INSERT INTO public.audit_logs(action,entity_type,entity_id,details)
  VALUES('notifications.recipient.verified','notification_recipient',
    $1::bigint,'{}'::jsonb)
 `,[recipientId]);
 return Object.freeze({status:'verified',recipientId});
}
module.exports={confirmRecipientChallenge,challengeDigest};
