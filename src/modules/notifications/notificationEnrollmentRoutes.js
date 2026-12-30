'use strict';
const {id,normalizeDestination}=require('./recipientVault');
const {challengeDigest}=require('./recipientProofService');
const channel={type:'string',enum:['telegram','email']};
const identifier={type:'string',pattern:'^[1-9][0-9]{0,18}$'};
const object=properties=>({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
async function notificationEnrollmentRoutes(app,{pool,broker}){
 if(typeof app.authenticate!=='function'||typeof pool?.query!=='function'||typeof broker?.request!=='function')throw Error('Enrollment API dependencies required');
 function route(url,body,run,hasId=false){
  app.post(url,{preHandler:[app.authenticate],config:{rateLimit:{max:10,timeWindow:'1 minute'}},schema:{body,...(hasId?{params:object({id:identifier})}:{})},
   preValidation:async(req,reply)=>{
    if(!req.body||Array.isArray(req.body)||Object.keys(req.body).some(k=>!Object.hasOwn(body.properties,k))||Object.keys(body.properties).some(k=>typeof req.body[k]!=='string'))
     return reply.code(400).send({error:'Solicitação inválida.'});
   }},async(req,reply)=>{
   reply.header('Cache-Control','no-store');
   let actorUserId,sessionId,recipientId;
   try{actorUserId=id(req.user.sub);sessionId=id(req.user.sid);if(hasId)recipientId=id(req.params.id);}catch{return reply.code(400).send({error:'Solicitação inválida.'});}
   let args={actorUserId,sessionId,recipientId};
   try{
    if(req.body.destination!==undefined){args.destination=normalizeDestination(req.body.channel,req.body.destination);if(req.body.channel==='telegram')id(args.destination);}
    if(req.body.challenge!==undefined)args.hash=challengeDigest(req.body.challenge).toString('hex');
   }catch{return reply.code(400).send({error:'Solicitação inválida.'});}
   try{
    const r=await run({...args,channel:req.body.channel});
    if(r.status==='rate_limited'){
     const delay=r.retryAfterSeconds;if(!Number.isSafeInteger(delay)||delay<1)throw Error('Invalid retry');
     return reply.header('Retry-After',String(delay)).code(429).send({status:'rate_limited',retryAfterSeconds:delay});
    }
    if(['challenge_sent','challenge_delivery_unconfirmed'].includes(r.status))return reply.code(202).send({status:r.status,recipientId:id(r.recipientId)});
    if(r.status==='verified')return {status:'verified'};
    if(['already_registered','limit'].includes(r.status))return reply.code(409).send({status:r.status});
    if(['unavailable','not_verifiable'].includes(r.status))return reply.code(404).send({error:'Confirmação ou recurso indisponível.'});
    if(r.status==='invalid')return reply.code(400).send({error:'Solicitação inválida.'});
    throw Error('Unexpected response');
   }catch{req.log.warn({component:'notifications'},'Enrollment unavailable');return reply.code(503).send({error:'Vinculação temporariamente indisponível.'});}
  });
 }
 route('/notifications/enrollment',object({channel,destination:{type:'string',minLength:1,maxLength:320}}),a=>broker.request({actorUserId:a.actorUserId,sessionId:a.sessionId,channel:a.channel,destination:a.destination,recipientId:null}));
 route('/notifications/recipients/:id/renew',object({channel}),a=>broker.request({actorUserId:a.actorUserId,sessionId:a.sessionId,channel:a.channel,recipientId:a.recipientId}),true);
 route('/notifications/recipients/:id/confirm-email',object({challenge:{type:'string',pattern:'^[A-Za-z0-9_-]{43}$'}}),async a=>{
  const r=await pool.query('SELECT * FROM public.mkm_notify_api_confirm_email($1::bigint,$2::bigint,$3::bigint,$4)',[a.actorUserId,a.sessionId,a.recipientId,a.hash]);
  return {status:r.rows[0]?.status,retryAfterSeconds:r.rows[0]?.retry_after_seconds};
 },true);
}
module.exports=notificationEnrollmentRoutes;
