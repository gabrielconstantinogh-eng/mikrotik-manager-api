'use strict';
const {id}=require('./recipientVault');
const {validatePreferences}=require('./digest/digestScheduleRepository');
const identifier={type:'string',pattern:'^[1-9][0-9]{0,18}$',maxLength:19};
const params=(scope=false)=>({type:'object',additionalProperties:false,required:scope?['id','equipmentId']:['id'],properties:{id:identifier,...(scope?{equipmentId:identifier}:{})}});
const object=(properties)=>({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
async function notificationConfigRoutes(app,{pool}){
 if(typeof app.authenticate!=='function'||typeof pool?.query!=='function')throw Error('Notification API dependencies required');
 const route=(method,url,sql,build,{scope=false,body}={})=>{
  app.route({method,url,preHandler:[app.authenticate],config:{rateLimit:{max:30,timeWindow:'1 minute'}},
   schema:{params:params(scope),...(body?{body}: {})},
   // Fastify may otherwise strip unknown keys or coerce booleans.
   preValidation:async(req,reply)=>{
    if(body){
     if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)||Object.keys(req.body).some(k=>!Object.hasOwn(body.properties,k)))
      return reply.code(400).send({error:'Configuração inválida.'});
     for(const [k,v] of Object.entries(body.properties))if(typeof req.body[k]!==v.type)return reply.code(400).send({error:'Configuração inválida.'});
    }else if(req.body!==undefined&&req.body!==null)return reply.code(400).send({error:'Corpo não permitido.'});
   },
   handler:async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    let args;
    try{args=[id(req.user.sub,'actor'),id(req.user.sid,'session'),id(req.params.id,'recipient'),...build(req)];}
    catch{return reply.code(400).send({error:'Configuração inválida.'});}
    try{
     const result=await pool.query(sql,args);
     const status=result.rows[0]?.status;
     if(status==='updated'||status==='unchanged')return {status};
     if(status==='unavailable')return reply.code(404).send({error:'Recurso indisponível.'});
     if(status==='invalid')return reply.code(400).send({error:'Configuração inválida.'});
     if(status==='limit')return reply.code(409).send({error:'Limite de autorizações atingido.'});
     throw Error('Unexpected contract result');
    }catch{req.log.warn({component:'notifications'},'Notification configuration unavailable');return reply.code(503).send({error:'Notificações temporariamente indisponíveis.'});}
   }
  });
 };
 const root='/notifications/recipients/:id';
 const state='SELECT public.mkm_notify_api_state($1::bigint,$2::bigint,$3::bigint,$4::text) AS status';
 const scope='SELECT public.mkm_notify_api_set_scope($1::bigint,$2::bigint,$3::bigint,$4::bigint,$5::boolean) AS status';
 route('PATCH',root+'/state',state,r=>[r.body.enabled?'enable':'disable'],{body:object({enabled:{type:'boolean'}})});
 route('DELETE',root,state,()=>['revoke']);
 for(const method of ['PUT','DELETE'])route(method,root+'/equipments/:equipmentId',scope,r=>[id(r.params.equipmentId,'equipment'),method==='PUT'],{scope:true});
 route('PUT',root+'/preferences','SELECT public.mkm_notify_api_set_preferences($1::bigint,$2::bigint,$3::bigint,$4::boolean,$5::boolean,$6::boolean,$7::text,$8::text) AS status',r=>{
  const p=validatePreferences(r.body);
  if(p.sendEmpty)throw Error('Empty digest not available');
  return [p.urgentEnabled,p.digestEnabled,p.sendEmpty,p.localTime,p.timezone];
 },{body:object({urgentEnabled:{type:'boolean'},digestEnabled:{type:'boolean'},sendEmpty:{type:'boolean',const:false},localTime:{type:'string',pattern:'^([01][0-9]|2[0-3]):[0-5][0-9]$'},timezone:{type:'string',minLength:1,maxLength:100}})});
}
module.exports=notificationConfigRoutes;
