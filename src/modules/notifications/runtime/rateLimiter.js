'use strict';
const {id,channelName}=require('../recipientVault');
const MODES=Object.freeze({telegram:['mkm_notify_rate_telegram','telegram'],email:['mkm_notify_rate_email','email'],digest:['mkm_notify_rate_digest','email']});
function decision(result){
 const row=result.rows?.[0];
 if(result.rows?.length!==1||typeof row.allowed!=='boolean'||!Number.isSafeInteger(row.retry_after_seconds)||
 row.retry_after_seconds<0||row.allowed!==(row.retry_after_seconds===0))throw Error('Invalid rate decision');
 return {allowed:row.allowed,retryAfterSeconds:row.retry_after_seconds};
}
function createDeliveryRateLimiter({db,mode}={}){
 if(!db||typeof db.query!=='function'||!Object.hasOwn(MODES,mode))throw Error('Rate limiter dependencies required');
 const [fn,channel]=MODES[mode];
 return Object.freeze({
  async reserve({recipientRef}){
   return decision(await db.query('SELECT * FROM public.'+fn+'($1::text)',[id(recipientRef,'recipientId')]));
  },
  async pause(seconds){
   const n=Number.isSafeInteger(seconds)&&seconds>0?Math.min(seconds,2147483647):60;
   await db.query('SELECT public.mkm_notify_pause_'+channel+'($1::integer)',[n]);
  }
 });
}
function createEnrollmentRateLimiter({db,vault}={}){
 if(!db||typeof db.query!=='function'||typeof vault?.seal!=='function')throw Error('Enrollment limiter dependencies required');
 return Object.freeze({
  async challenge({channel,actorUserId,destination}){
   channelName(channel);id(actorUserId,'actorUserId');
   const hash=vault.seal({userId:actorUserId,channel,destination}).destinationLookup;
   return decision(await db.query('SELECT * FROM public.mkm_notify_rate_challenge($1,$2,$3)',[channel,actorUserId,hash]));
  },
  async confirm({channel,actorUserId}){
   return decision(await db.query('SELECT * FROM public.mkm_notify_rate_confirm($1,$2)',[channelName(channel),id(actorUserId,'actorUserId')]));
  }
 });
}
module.exports={createDeliveryRateLimiter,createEnrollmentRateLimiter};
