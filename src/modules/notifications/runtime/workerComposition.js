'use strict';
const {createDeliveryRateLimiter}=require('./rateLimiter');
const {createNotificationMaintenance}=require('./notificationMaintenance');
const {createWorkerContracts}=require('./workerContracts');
const {runtimePlan}=require('./runtimePlan');
const {createWorkerSupervisor}=require('./workerSupervisor');
const {createNotificationWorker}=require('../notificationDeliveryWorker');
const {createTelegramClient}=require('../telegram/telegramClient');
const {createTelegramDeliveryAdapter}=require('../telegram/telegramDeliveryAdapter');
const {createTelegramPolling}=require('../telegram/telegramPolling');
const {createTelegramStartReply}=require('../telegram/telegramStartReply');
const {createBrevoClient}=require('../email/brevoClient');
const {createEmailDeliveryAdapter}=require('../email/emailDeliveryAdapter');
const {createDigestDeliveryAdapter}=require('../digest/digestDeliveryAdapter');
const {createDigestScheduler}=require('../digest/digestScheduler');
const outbox=require('../notificationOutboxRepository');
const digest=require('../digest/digestOutboxRepository');
const {createTransitionPublisher}=require('./transitionPublisher');
function bindRepository(pool,repository){
 return Object.freeze({
  claimNext:args=>repository.claimNext(pool,args),
  acknowledge:args=>repository.acknowledge(pool,args),
  reject:args=>repository.reject(pool,args),
  deferLocal:args=>repository.deferLocal(pool,args)
 });
}
// Composition is explicit, with trusted dependencies. No import side effects.
// This is a laboratory/runtime contract, not authorization to start production.
function composeWorker({mode,enabled='0',pool,credentials={},scope,report,wait,telegramStart=false,
 telegramFactory=createTelegramClient,brevoFactory=createBrevoClient}={}){
 const plan=runtimePlan({mode,enabled});
 if(!plan.enabled)return createWorkerSupervisor({name:mode,runOnce:async()=>({status:'disabled'})});
 if(!pool||typeof pool.query!=='function'||typeof pool.connect!=='function')throw Error('Worker pool required');
 // Validate scope before constructing any provider client.
 if(['telegram','email'].includes(mode)&&typeof scope?.authorizeEquipment!=='function')throw Error('Equipment authorization required');
 if(mode==='digest'&&typeof scope?.resolveScope!=='function')throw Error('Digest scope required');
 const worker=(channel,repository,deliver)=>createNotificationWorker({
  enabled:true,channel,repository:bindRepository(pool,repository),deliver,
  rateLimiter:createDeliveryRateLimiter({db:pool,mode})});
 let runOnce,idleMs=2000,activeMs=250;
 if(mode==='publisher'){
  runOnce=createTransitionPublisher({pool,scope,contracts:createWorkerContracts('publisher')}).runOnce;
 }else if(mode==='maintenance'){
  idleMs=60000;activeMs=60000;
  runOnce=createNotificationMaintenance({pool,enabled:true}).runOnce;
 }else if(mode==='telegram'||mode==='telegram-poll'){
  if(!credentials.vault||!credentials.token||!credentials.botId)throw Error('Telegram credentials required');
  const telegram=telegramFactory({token:credentials.token});
  if(mode==='telegram-poll'){
   runOnce=createTelegramPolling({pool,telegram,vault:credentials.vault,botId:credentials.botId,enabled:true,contracts:createWorkerContracts('telegram-poll'),startReply:telegramStart?createTelegramStartReply({vault:credentials.vault,telegram}):null}).runOnce;
   activeMs=1000;
  }else{
   const deliver=createTelegramDeliveryAdapter({db:pool,vault:credentials.vault,telegram,authorizeEquipment:scope.authorizeEquipment});
   const delivery=worker('telegram',outbox,deliver);
   // Authenticate actual bot before claiming; mismatch must stop the supervisor.
   let verified=false;
   runOnce=async({signal})=>{
    if(!verified){
     const me=await telegram.getMe({signal});
     if(me.id!==credentials.botId)return {status:'identity_mismatch'};
     verified=true;
    }
    if(signal.aborted)return {status:'stopped'};
    return delivery.runOnce();
   };
  }
 }else{
  if(!credentials.vault||!credentials.apiKey||!credentials.senderEmail)throw Error('Brevo credentials required');
  const brevo=brevoFactory({apiKey:credentials.apiKey,senderEmail:credentials.senderEmail});
  if(mode==='email'){
   runOnce=worker('email',outbox,createEmailDeliveryAdapter({db:pool,vault:credentials.vault,brevo,authorizeEquipment:scope.authorizeEquipment})).runOnce;
  }else{
   const scheduler=createDigestScheduler({pool,enabled:true,restricted:true});
   const materializer=digest.createDigestMaterializer({pool,enabled:true,resolveScope:scope.resolveScope,contracts:createWorkerContracts('digest')});
   const delivery=worker('email',digest,createDigestDeliveryAdapter({db:pool,vault:credentials.vault,brevo,resolveScope:scope.resolveScope}));
   runOnce=async({signal})=>{
    const scheduled=await scheduler.runOnce();
    if(signal.aborted)return {status:'stopped'};
    const built=await materializer.runOnce();
    if(signal.aborted)return {status:'stopped'};
    const sent=await delivery.runOnce();
    if(sent.status!=='idle')return sent;
    if(built.status!=='idle')return built;
    return scheduled.pending>0?{status:'completed'}:{status:'idle'};
   };
  }
 }
 return createWorkerSupervisor({name:mode,enabled:true,runOnce,report,wait,idleMs,activeMs});
}
module.exports={composeWorker,bindRepository};
