'use strict';
const {loadRuntimeCredentials}=require('./runtimeCredentials');
const {createTelegramClient}=require('../telegram/telegramClient');
const {normalizeDestination}=require('../recipientVault');
async function verifyProviders({directory,fetchImpl=globalThis.fetch}={}){
 const tg=loadRuntimeCredentials({mode:'telegram',directory});
 const email=loadRuntimeCredentials({mode:'email',directory});
 const me=await createTelegramClient({token:tg.token,fetchImpl}).getMe();
 if(me.id!==tg.botId||! /^[A-Za-z0-9_]{5,32}$/.test(me.username))throw Error('BOT_IDENTITY');
 const info=await fetchImpl('https://api.telegram.org/bot'+tg.token+'/getWebhookInfo',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(15000)});
 if(!info.ok)throw Error('BOT_WEBHOOK_CHECK');
 const webhook=await info.json();
 if(webhook?.ok!==true||webhook.result?.url!=='')throw Error('BOT_WEBHOOK_ACTIVE_OR_UNKNOWN');
 const response=await fetchImpl('https://api.brevo.com/v3/senders',{method:'GET',redirect:'error',headers:{'api-key':email.apiKey,accept:'application/json'},signal:AbortSignal.timeout(15000)});
 if(!response.ok){
  const error=Error('BREVO_SENDER_CHECK');
  error.httpStatus=response.status;
  // Only a closed vocabulary. Never print the provider's free-text message,
  // which can contain IP addresses, credentials or account information.
  const known=['unauthorized','permission_denied','forbidden','invalid_parameter','document_not_found','not_found','too_many_requests','rate_limit','internal_server_error','invalid_api_key','ip_not_authorized'];
  try{
   const body=await response.json();
   error.providerCode=known.includes(body?.code)?body.code:'UNCLASSIFIED';
   if(typeof body?.message==='string'){
    if(/(?:ip address|ip)\s.*(?:not authori[sz]ed|not allowed|not whitelisted|blocked)|unrecognised ip|unrecognized ip/i.test(body.message))error.hint='IP_RESTRICTION';
    else if(/(?:api key|apikey).*(?:invalid|not found|expired|revoked)|key not found/i.test(body.message))error.hint='KEY_REJECTED';
    else if(/permission|scope|access denied/i.test(body.message))error.hint='PERMISSION_RESTRICTION';
   }
  }catch{error.providerCode='UNCLASSIFIED';}
  throw error;
 }
 const data=await response.json();
 if(!Array.isArray(data?.senders)||!data.senders.some(s=>{try{return s.active===true&&normalizeDestination('email',s.email)===email.senderEmail}catch{return false}}))throw Error('BREVO_SENDER_INACTIVE_OR_MISSING');
 return {botUsername:me.username};
}
module.exports={verifyProviders};
