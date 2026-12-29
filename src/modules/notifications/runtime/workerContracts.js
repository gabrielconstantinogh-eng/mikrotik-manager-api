'use strict';
const {id,channelName}=require('../recipientVault');
const {buildNotificationIntent}=require('../notificationIntent');
function createWorkerContracts(mode){
 if(!['publisher','digest','telegram-poll'].includes(mode))throw Error('Invalid contract mode');
 async function lockRecipient(c,{recipientId,channel='email',skipLocked=false}={}){
  id(recipientId,'recipientId');channelName(channel);
  if(mode==='digest'){
   if(channel!=='email'||skipLocked!==true)throw Error('Invalid digest lock');
   return (await c.query('SELECT public.mkm_notify_digest_lock($1::bigint) AS allowed',[recipientId])).rows[0]?.allowed===true;
  }
  if(mode!=='publisher')throw Error('Invalid recipient lock mode');
  return (await c.query('SELECT public.mkm_notify_lock_recipient($1::bigint,$2,$3::boolean) AS allowed',[recipientId,channel,skipLocked])).rows[0]?.allowed===true;
 }
 async function lockEvent(c,eventId){
  if(mode!=='publisher')throw Error('Invalid event lock mode');
  return c.query('SELECT * FROM public.mkm_notify_lock_event($1::bigint)',[id(eventId,'eventId')]);
 }
 async function insertIntent(c,args){
  if(mode!=='publisher')throw Error('Invalid publisher mode');
  const i=buildNotificationIntent(args);
  return (await c.query('SELECT public.mkm_notify_publish_intent($1::bigint,$2,$3,$4::bigint,$5) AS id',
   [i.eventId,i.eventAction,i.channel,i.recipientRef,i.idempotencyKey])).rows[0]?.id??null;
 }
 async function lockPendingTelegram(c,recipientId){
  if(mode!=='telegram-poll')throw Error('Invalid polling mode');
  return c.query('SELECT * FROM public.mkm_notify_poll_lock($1::bigint)',[id(recipientId,'recipientId')]);
 }
 async function confirmTelegram(c,{recipientId,digest}){
  if(mode!=='telegram-poll'||!Buffer.isBuffer(digest)||digest.length!==32)throw Error('Invalid proof contract');
  const result=await c.query('SELECT public.mkm_notify_poll_confirm($1::bigint,$2) AS verified',[id(recipientId,'recipientId'),digest.toString('hex')]);
  return result.rows[0]?.verified===true?{status:'verified',recipientId}:{status:'not_verifiable'};
 }
 async function lockPreferences(c,recipientId){
  return (await c.query('SELECT * FROM public.mkm_notify_lock_preferences($1::bigint)',[id(recipientId,'recipientId')])).rows[0]??null;
 }
 async function recordDigest(c,{eventId,eventAction,recipientId}){
  if(mode!=='publisher')throw Error('Invalid ledger mode');
  return (await c.query('SELECT public.mkm_notify_record_digest_event($1::bigint,$2,$3::bigint) AS recorded',[id(eventId,'eventId'),eventAction,id(recipientId,'recipientId')])).rows[0]?.recorded===true;
 }
 return Object.freeze({lockRecipient,lockEvent,insertIntent,lockPendingTelegram,confirmTelegram,lockPreferences,recordDigest});
}
module.exports={createWorkerContracts};
