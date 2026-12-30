'use strict';
const {randomBytes}=require('node:crypto');
const {id,channelName,normalizeDestination}=require('../recipientVault');
const {challengeDigest}=require('../recipientProofService');
const {formatEmailConfirmation}=require('../email/emailMessageFormatter');
// Dedicated trusted process only. The API must never instantiate this
// service with its own DB role or provider credentials.
function createEnrollmentBroker({pool,vault,telegram,brevo,botId}={}){
 if(typeof pool?.query!=='function'||typeof vault?.seal!=='function'||typeof vault?.open!=='function'||typeof telegram?.getMe!=='function'||typeof telegram?.sendMessage!=='function'||typeof brevo?.sendMessage!=='function')throw Error('Enrollment broker dependencies required');
 id(botId,'botId');
 async function request({actorUserId,sessionId,channel,destination,recipientId=null,signal}={}){
  id(actorUserId);id(sessionId,'sessionId');channelName(channel);
  if(recipientId!==null){
   id(recipientId,'recipientId');
   const result=await pool.query('SELECT * FROM public.mkm_notify_enrollment_destination($1::bigint,$2::bigint,$3::bigint,$4)',[actorUserId,sessionId,recipientId,channel]);
   if(result.rows.length!==1)return {status:'unavailable'};
   const r=result.rows[0];
   destination=vault.open({userId:actorUserId,channel,ciphertext:r.destination_ciphertext,nonce:r.destination_nonce,tag:r.destination_tag});
  }
  destination=normalizeDestination(channel,destination);
  if(channel==='telegram')id(destination,'chatId');
  const sealed=vault.seal({userId:actorUserId,channel,destination});
  const challenge=randomBytes(32).toString('base64url');
  const result=await pool.query('SELECT * FROM public.mkm_notify_enrollment_prepare($1::bigint,$2::bigint,$3,$4,$5::bytea,$6::bytea,$7::bytea,$8,$9::bigint)',[actorUserId,sessionId,channel,sealed.destinationLookup,sealed.destinationCiphertext,sealed.destinationNonce,sealed.destinationTag,challengeDigest(challenge).toString('hex'),recipientId]);
  const row=result.rows[0];
  if(row?.status==='rate_limited')return {status:'rate_limited',retryAfterSeconds:row.retry_after_seconds};
  if(['unavailable','already_registered','limit','invalid'].includes(row?.status))return {status:row.status};
  if(row?.status!=='pending')throw Error('Unexpected enrollment result');
  const rid=id(row.recipient_id,'recipientId');
  try{
   if(channel==='telegram'){
    const me=await telegram.getMe({signal});if(me.id!==botId)throw Error('Bot identity mismatch');
    await telegram.sendMessage({chatId:destination,text:'MikroTik Manager — confirme seu destinatário enviando neste chat:\n/confirm '+rid+' '+challenge+'\nCódigo válido por 10 minutos. Não compartilhe. Alertas permanecem desabilitados.',signal});
   }else{
    const sent=await brevo.sendMessage({to:destination,...formatEmailConfirmation({challenge}),signal});
    if(sent?.status!=='accepted')throw Error('Unconfirmed submission');
   }
   return {status:'challenge_sent',recipientId:rid};
  }catch(e){
   if(e?.code==='RATE_LIMITED'){
    const delay=Number.isSafeInteger(e.retryAfter)&&e.retryAfter>0?Math.min(e.retryAfter,86400):60;
    try{await pool.query('SELECT public.mkm_notify_pause_'+channel+'($1::integer)',[delay]);}catch{}
   }
   return {status:'challenge_delivery_unconfirmed',recipientId:rid};
  }
 }
 return Object.freeze({request});
}
module.exports={createEnrollmentBroker};
