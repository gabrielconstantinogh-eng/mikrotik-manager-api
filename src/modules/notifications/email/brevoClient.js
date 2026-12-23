'use strict';
const {normalizeDestination}=require('../recipientVault');
class BrevoError extends Error{
 constructor(code,retryAfter){super(code);this.name='BrevoError';this.code=code;
  if(retryAfter!==undefined)this.retryAfter=retryAfter;}
}
function retryAfter(value,now=Date.now()){
 if(typeof value!=='string'||!value)return undefined;
 const n=/^\d+$/.test(value)?Number(value):Math.ceil((Date.parse(value)-now)/1000);
 return Number.isSafeInteger(n)&&n>0?n:undefined;
}
function createBrevoClient({apiKey,senderEmail,senderName='MikroTik Manager - Alertas',fetchImpl=globalThis.fetch}={}){
 if(typeof apiKey!=='string'||!/^[!-~]{16,512}$/.test(apiKey)||typeof fetchImpl!=='function')
  throw Error('Brevo configuration required');
 const sender=normalizeDestination('email',senderEmail);
 if(typeof senderName!=='string'||!senderName.trim()||senderName.length>100||/[\x00-\x1f\x7f]/.test(senderName))
  throw Error('Invalid sender name');
 async function sendMessage({to,subject,text,html,signal}={}){
  const email=normalizeDestination('email',to);
  if(typeof subject!=='string'||!subject.trim()||subject.length>200||/[\x00-\x1f\x7f]/.test(subject)||
     typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>128000||
     typeof html!=='string'||!html.trim()||Buffer.byteLength(html)>256000)
   throw Error('Invalid email content');
  let response;
  try{
   const timeout=AbortSignal.timeout(15000);
   response=await fetchImpl('https://api.brevo.com/v3/smtp/email',{
    method:'POST',redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout,
    headers:{'api-key':apiKey,accept:'application/json','content-type':'application/json'},
    body:JSON.stringify({sender:{name:senderName,email:sender},to:[{email}],
     subject,textContent:text,htmlContent:html})
   });
  }catch{throw new BrevoError('UNKNOWN_OUTCOME');}
  if(response.status!==201){
   // Never log or expose response bodies; they may contain email addresses.
   try{await response.body?.cancel();}catch{}
   if(response.status===429)throw new BrevoError('RATE_LIMITED',retryAfter(response.headers?.get('retry-after')));
   if(response.status===401||response.status===403)throw new BrevoError('INVALID_CREDENTIALS_OR_PERMISSION');
   // A 400 can be sender configuration, not a bad recipient. No guessing.
   if(response.status===400||response.status===422)throw new BrevoError('REQUEST_REJECTED');
   throw new BrevoError('UNKNOWN_OUTCOME');
  }
  let data;
  try{data=await response.json();}catch{throw new BrevoError('UNKNOWN_OUTCOME');}
  if(typeof data?.messageId!=='string'||!data.messageId.trim()||data.messageId.length>1024)
   throw new BrevoError('UNKNOWN_OUTCOME');
  // Accepted by provider, NOT proof of arrival in inbox.
  return Object.freeze({status:'accepted'});
 }
 return Object.freeze({sendMessage});
}
module.exports={createBrevoClient,BrevoError,retryAfter};
