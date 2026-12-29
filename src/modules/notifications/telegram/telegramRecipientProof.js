'use strict';
const {timingSafeEqual}=require('node:crypto');
const {parseTelegramUpdate}=require('./telegramUpdateParser');
const {challengeDigest,confirmRecipientChallenge}=require('../recipientProofService');

// Internal boundary: raw updates must come from the configured bot's
// authenticated getUpdates transport, never from a public HTTP endpoint.
// Caller owns the transaction and must commit even a rejected valid attempt.
async function confirmTelegramUpdate(client,{update,vault,contracts=null}={}){
 const parsed=parseTelegramUpdate(update);
 if(parsed?.command!=='confirm')return {status:'ignored'};
 try{challengeDigest(parsed.challenge);}
 catch{return {status:'not_verifiable'};}
 if(!client||typeof client.query!=='function'||
    !vault||typeof vault.open!=='function')
  throw Error('Telegram proof dependencies required');
 await client.query('SAVEPOINT mkm_telegram_proof_transaction_required');
 await client.query('RELEASE SAVEPOINT mkm_telegram_proof_transaction_required');
 // Lock the same recipient through destination authentication and proof
 // consumption. Revocation or replacement cannot race that decision.
 const result=contracts?await contracts.lockPendingTelegram(client,parsed.recipientId):await client.query(`
  SELECT r.user_id::text AS user_id,r.destination_ciphertext,
    r.destination_nonce,r.destination_tag
  FROM public.notification_recipients r
  JOIN public.users u ON u.id=r.user_id AND u.is_active=TRUE
  WHERE r.id=$1::bigint AND r.channel='telegram' AND r.status='pending'
  FOR UPDATE OF r
  FOR SHARE OF u
 `,[parsed.recipientId]);
 if(result.rows.length!==1)return {status:'not_verifiable'};
 const row=result.rows[0];
 let destination;
 try{
  destination=vault.open({userId:row.user_id,channel:'telegram',
    ciphertext:row.destination_ciphertext,nonce:row.destination_nonce,
    tag:row.destination_tag});
 }catch{throw Error('Telegram recipient cannot be authenticated');}
 const a=Buffer.from(destination,'utf8'),b=Buffer.from(parsed.chatId,'utf8');
 if(a.length!==b.length||!timingSafeEqual(a,b))
  return {status:'not_verifiable'};
 // Wrong-chat attempts never consume the legitimate recipient's attempt budget.
 if(contracts)return contracts.confirmTelegram(client,{recipientId:parsed.recipientId,digest:challengeDigest(parsed.challenge)});
 return confirmRecipientChallenge(client,{
  recipientId:parsed.recipientId,channel:'telegram',challenge:parsed.challenge
 });
}
module.exports={confirmTelegramUpdate};
