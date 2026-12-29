'use strict';
const {randomBytes}=require('node:crypto');
const {id,normalizeDestination}=require('../recipientVault');
const {prepareRecipientEnrollment}=require('../recipientEnrollment');
const {challengeDigest}=require('../recipientProofService');
const {formatEmailConfirmation}=require('./emailMessageFormatter');
const {confirmEmailRecipient}=require('./emailRecipientProof');
// Trusted internal callers only. No HTTP route, no automatic resend.
function createEmailEnrollmentService({pool,vault,brevo,rateLimiter=null}={}){
 if(!pool||typeof pool.connect!=='function'||!vault||typeof vault.seal!=='function'||
    typeof vault.open!=='function'||!brevo||typeof brevo.sendMessage!=='function')
  throw Error('Email enrollment dependencies required');
 if(rateLimiter!==null&&(typeof rateLimiter.challenge!=='function'||typeof rateLimiter.confirm!=='function'))throw Error('Invalid enrollment limiter');
 async function budget(actorUserId,destination){
  if(rateLimiter===null)return null;
  const b=await rateLimiter.challenge({channel:'email',actorUserId,destination});
  return b.allowed===true?null:{status:'rate_limited',retryAfterSeconds:b.retryAfterSeconds};
 }
 async function tx(work){
  const c=await pool.connect();let destroy=false;
  try{await c.query('BEGIN');const result=await work(c);await c.query('COMMIT');return result;}
  catch{try{await c.query('ROLLBACK');}catch{destroy=true;}throw Error('Email enrollment transaction failed');}
  finally{c.release(destroy);}
 }
 async function send(p,signal){
  if(p.status!=='pending')return {status:p.status};
  try{
   const result=await brevo.sendMessage({to:p.destination,...formatEmailConfirmation({challenge:p.challenge}),signal});
   if(result?.status!=='accepted')throw Error('Unconfirmed submission');
   return {status:'challenge_sent',recipientId:p.recipientId};
  }catch{return {status:'challenge_delivery_unconfirmed',recipientId:p.recipientId};}
 }
 async function enroll({actorUserId,email,signal}={}){
  id(actorUserId,'actorUserId');const destination=normalizeDestination('email',email);
  const denied=await budget(actorUserId,destination);if(denied)return denied;
  const p=await tx(async c=>{
   const result=await prepareRecipientEnrollment(c,{userId:actorUserId,channel:'email',destination,vault});
   if(result.status!=='pending')return {status:result.status};
   return {status:'pending',recipientId:result.recipientId,destination,challenge:result.outOfBandChallenge};
  });
  return send(p,signal);
 }
 async function renew({actorUserId,recipientId,signal}={}){
  id(actorUserId,'actorUserId');id(recipientId,'recipientId');
  const p=await tx(async c=>{
   const u=await c.query('SELECT id FROM public.users WHERE id=$1::bigint AND is_active=TRUE FOR SHARE',[actorUserId]);
   if(u.rows.length!==1)return {status:'not_available'};
   const r=await c.query(`
    SELECT destination_ciphertext,destination_nonce,destination_tag
    FROM public.notification_recipients WHERE id=$1::bigint AND user_id=$2::bigint
     AND channel='email' AND status='pending' FOR UPDATE
   `,[recipientId,actorUserId]);
   if(r.rows.length!==1)return {status:'not_available'};
   const row=r.rows[0];
   const destination=vault.open({userId:actorUserId,channel:'email',ciphertext:row.destination_ciphertext,
    nonce:row.destination_nonce,tag:row.destination_tag});
   const challenge=randomBytes(32).toString('base64url');
   const update=await c.query(`
    UPDATE public.notification_recipient_proofs SET challenge_hash=$2,
     created_at=statement_timestamp(),expires_at=statement_timestamp()+interval '10 minutes',failed_attempts=0
    WHERE recipient_id=$1::bigint AND consumed_at IS NULL AND expires_at<=statement_timestamp()
    RETURNING recipient_id
   `,[recipientId,challengeDigest(challenge).toString('hex')]);
   if(update.rowCount!==1)return {status:'not_available'};
   await c.query(`
    INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
    VALUES($1::bigint,'notifications.recipient.proof_renewed','notification_recipient',$2::bigint,'{}'::jsonb)
   `,[actorUserId,recipientId]);
   return {status:'pending',recipientId,destination,challenge};
  });
  if(p.status==='pending'){const denied=await budget(actorUserId,p.destination);if(denied)return denied;}
  return send(p,signal);
 }
 async function confirm(args){
  if(rateLimiter!==null){
   const b=await rateLimiter.confirm({channel:'email',actorUserId:args.actorUserId});
   if(b.allowed!==true)return {status:'rate_limited',retryAfterSeconds:b.retryAfterSeconds};
  }
  return tx(c=>confirmEmailRecipient(c,args));
 }
 return Object.freeze({enroll,renew,confirm});
}
module.exports={createEmailEnrollmentService};
