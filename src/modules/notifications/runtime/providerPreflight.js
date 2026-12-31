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
 if(!response.ok)throw Error('BREVO_SENDER_CHECK');
 const data=await response.json();
 if(!Array.isArray(data?.senders)||!data.senders.some(s=>{try{return s.active===true&&normalizeDestination('email',s.email)===email.senderEmail}catch{return false}}))throw Error('BREVO_SENDER_INACTIVE_OR_MISSING');
 return {botUsername:me.username};
}
module.exports={verifyProviders};
