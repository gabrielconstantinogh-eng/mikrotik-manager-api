'use strict';
const {randomBytes,createHash}=require('node:crypto');
const {channelName,id}=require('./recipientVault');

// Internal-only; deliberately NOT exported through HTTP, IPC or jobs.
// A future verified channel adapter must deliver the challenge out of band.
// Returning this token directly to a user would defeat contact verification.
async function prepareRecipientEnrollment(client,{
 userId,channel,destination,vault
}={}){
 id(userId);channelName(channel);
 if(!vault||typeof vault.seal!=='function'||
    !client||typeof client.query!=='function')
  throw Error('Recipient enrollment is not configured');
 const sealed=vault.seal({userId,channel,destination});
 await client.query('SAVEPOINT mkm_recipient_transaction_required');
 await client.query('RELEASE SAVEPOINT mkm_recipient_transaction_required');
 const user=await client.query(`
  SELECT id::text AS id FROM public.users
  WHERE id=$1::bigint AND is_active=TRUE FOR UPDATE
 `,[userId]);
 if(user.rows.length!==1)return Object.freeze({status:'not_authorized'});

 const result=await client.query(`
  INSERT INTO public.notification_recipients(
   user_id,channel,destination_lookup,destination_ciphertext,
   destination_nonce,destination_tag)
  VALUES($1::bigint,$2,$3,$4,$5,$6)
  ON CONFLICT(user_id,channel,destination_lookup) DO NOTHING
  RETURNING id::text
 `,[userId,channel,sealed.destinationLookup,sealed.destinationCiphertext,
    sealed.destinationNonce,sealed.destinationTag]);
 const recipientId=result.rows[0]?.id;
 if(!recipientId)return Object.freeze({status:'already_registered'});
 const token=randomBytes(32).toString('base64url');
 const challengeHash=createHash('sha256').update(token).digest('hex');
 await client.query(`
  INSERT INTO public.notification_recipient_proofs(
    recipient_id,challenge_hash,expires_at)
  VALUES($1::bigint,$2,statement_timestamp()+interval '10 minutes')
 `,[recipientId,challengeHash]);
 return Object.freeze({
  status:'pending',recipientId,channel,
  // Secret to pass ONLY to a future server-side channel sender.
  outOfBandChallenge:token
 });
}

// Metadata-only projection, no decrypted destination or challenge hash.
async function listRecipientMetadata(client,{userId}={}){
 id(userId);
 if(!client||typeof client.query!=='function')throw Error('Database required');
 const res=await client.query(`
  SELECT r.id::text AS id,r.channel,r.status,r.enabled,
   r.created_at,r.verified_at,r.revoked_at
  FROM public.notification_recipients r
  JOIN public.users u ON u.id=r.user_id AND u.is_active=TRUE
  WHERE r.user_id=$1::bigint ORDER BY r.id
 `,[userId]);
 return res.rows.map(row=>Object.freeze({
  id:String(row.id),channel:row.channel,status:row.status,
  enabled:row.enabled===true,createdAt:row.created_at,
  verifiedAt:row.verified_at,revokedAt:row.revoked_at
 }));
}
module.exports={prepareRecipientEnrollment,listRecipientMetadata};
