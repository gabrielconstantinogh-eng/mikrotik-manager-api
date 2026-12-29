'use strict';
const {randomBytes}=require('node:crypto');
const {id,normalizeDestination}=require('../recipientVault');
const {prepareRecipientEnrollment}=require('../recipientEnrollment');
const {challengeDigest}=require('../recipientProofService');

// Only for trusted internal callers with an authenticated local user ID.
// No public endpoint; never return the challenge to an API/IPC caller.
// A failed send leaves the pending proof intact until its expiry.
function createTelegramEnrollmentService({pool,vault,telegram,rateLimiter=null}={}){
 if(!pool||typeof pool.connect!=='function'||!vault||
    typeof vault.seal!=='function'||typeof vault.open!=='function'||
    !telegram||typeof telegram.sendMessage!=='function')
  throw Error('Telegram enrollment dependencies required');
 if(rateLimiter!==null&&(typeof rateLimiter.challenge!=='function'||typeof rateLimiter.confirm!=='function'))throw Error('Invalid enrollment limiter');
 async function budget(actorUserId,destination){
  if(rateLimiter===null)return null;
  const b=await rateLimiter.challenge({channel:'telegram',actorUserId,destination});
  return b.allowed===true?null:{status:'rate_limited',retryAfterSeconds:b.retryAfterSeconds};
 }
 async function transaction(work){
  const client=await pool.connect();
  let destroy=false;
  try{
   await client.query('BEGIN');
   const result=await work(client);
   await client.query('COMMIT');
   return result;
  }catch{
   try{await client.query('ROLLBACK');}catch{destroy=true;}
   throw Error('Telegram enrollment transaction failed');
  }finally{client.release(destroy);}
 }
 async function deliver(prepared,signal){
  if(prepared.status!=='pending')return {status:prepared.status};
  try{
   await telegram.sendMessage({chatId:prepared.chatId,signal,text:[
    'MikroTik Manager — confirmação de destinatário','',
    'Se você solicitou a vinculação, envie o comando abaixo nesta conversa.',
    'O código é válido por até 10 minutos. Não compartilhe o código.',
    '', '/confirm '+prepared.recipientId+' '+prepared.challenge,
    '', 'A confirmação não ativa os alertas automaticamente.'
   ].join('\n')});
   return {status:'challenge_sent',recipientId:prepared.recipientId};
  }catch{
   // A transport failure can mean that Telegram accepted the message.
   // Do not retry automatically or invalidate the possibly delivered code.
   return {status:'challenge_delivery_unconfirmed',recipientId:prepared.recipientId};
  }
 }
 async function enroll({actorUserId,chatId,signal}={}){
  id(actorUserId,'actorUserId');
  normalizeDestination('telegram',chatId);
  if(!/^[1-9][0-9]*$/.test(chatId))throw Error('Private chat required');
  const denied=await budget(actorUserId,chatId);if(denied)return denied;
  const prepared=await transaction(async client=>{
   const result=await prepareRecipientEnrollment(client,{
    userId:actorUserId,channel:'telegram',destination:chatId,vault
   });
   if(result.status!=='pending')return {status:result.status};
   return {status:'pending',recipientId:result.recipientId,
    chatId,challenge:result.outOfBandChallenge};
  });
  return deliver(prepared,signal);
 }
 async function renew({actorUserId,recipientId,signal}={}){
  id(actorUserId,'actorUserId');id(recipientId,'recipientId');
  const prepared=await transaction(async client=>{
   // Use the same lock order as enrollment: active user, then recipient,
   // then proof. Shared user lock serializes account deactivation.
   const user=await client.query(`
    SELECT id FROM public.users WHERE id=$1::bigint AND is_active=TRUE
    FOR SHARE
   `,[actorUserId]);
   if(user.rows.length!==1)return {status:'not_available'};
   const res=await client.query(`
    SELECT destination_ciphertext,destination_nonce,destination_tag
    FROM public.notification_recipients
    WHERE id=$1::bigint AND user_id=$2::bigint
      AND channel='telegram' AND status='pending'
    FOR UPDATE
   `,[recipientId,actorUserId]);
   if(res.rows.length!==1)return {status:'not_available'};
   const row=res.rows[0];
   const chatId=vault.open({userId:actorUserId,channel:'telegram',
    ciphertext:row.destination_ciphertext,nonce:row.destination_nonce,
    tag:row.destination_tag});
   if(!/^[1-9][0-9]*$/.test(chatId))throw Error('Private chat required');
   const challenge=randomBytes(32).toString('base64url');
   // Renewal only after expiry, even when the attempt budget is exhausted.
   // This bounds repeated deliveries and prevents resetting a live budget.
   const renewed=await client.query(`
    UPDATE public.notification_recipient_proofs SET
     challenge_hash=$2,created_at=statement_timestamp(),
     expires_at=statement_timestamp()+interval '10 minutes',
     failed_attempts=0
    WHERE recipient_id=$1::bigint AND consumed_at IS NULL
      AND expires_at<=statement_timestamp()
    RETURNING recipient_id
   `,[recipientId,challengeDigest(challenge).toString('hex')]);
   if(renewed.rowCount!==1)return {status:'not_available'};
   await client.query(`
    INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
    VALUES($1::bigint,'notifications.recipient.proof_renewed',
     'notification_recipient',$2::bigint,'{}'::jsonb)
   `,[actorUserId,recipientId]);
   return {status:'pending',recipientId,chatId,challenge};
  });
  if(prepared.status==='pending'){const denied=await budget(actorUserId,prepared.chatId);if(denied)return denied;}
  return deliver(prepared,signal);
 }
 return Object.freeze({enroll,renew});
}
module.exports={createTelegramEnrollmentService};
