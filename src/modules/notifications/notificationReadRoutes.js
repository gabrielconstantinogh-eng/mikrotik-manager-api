'use strict';
const {id}=require('./recipientVault');
const identifier={type:'string',pattern:'^[1-9][0-9]{0,18}$',maxLength:19};
const params={type:'object',additionalProperties:false,required:['id'],properties:{id:identifier}};
const query=(cursor)=>({type:'object',additionalProperties:false,properties:{[cursor]:identifier,limit:{type:'integer',minimum:1,maximum:100,default:50}}});
const pick=(r,keys)=>Object.fromEntries(keys.map(k=>[k,r[k]]));
const fields={
 recipients:['id','channel','status','enabled','created_at','verified_at','revoked_at','proof_expires_at'],
 preferences:['urgent_enabled','digest_enabled','send_empty','local_time','timezone','next_due_at'],
 scope:['equipment_id','name','granted','monitoring_enabled'],
 history:['id','event_type','event_action','severity','equipment_id','status','attempt_count','created_at','delivered_at','last_error_code'],
 digests:['id','status','window_start','window_end','created_at','delivered_at','last_error_code']
};
async function notificationReadRoutes(app,{pool}){
 if(typeof app.authenticate!=='function'||typeof pool?.query!=='function')throw Error('Notification API dependencies required');
 const auth={preHandler:[app.authenticate],config:{rateLimit:{max:60,timeWindow:'1 minute'}}};
 const route=(path,name,fn,{detail=false,cursor='after',single=false}={})=>{
  app.get(path,{...auth,schema:{...(detail?{params}:{}),...(!single?{querystring:query(cursor)}:{})}},async(req,reply)=>{
   reply.header('Cache-Control','no-store');
   let actor,session,recipient,position;
   try{
    actor=id(req.user.sub,'actor');session=id(req.user.sid,'session');
    if(detail)recipient=id(req.params.id,'recipient');
    if(!single)position=req.query[cursor]===undefined?(cursor==='after'?'0':null):id(req.query[cursor],'cursor');
   }catch{return reply.code(400).send({error:'Identificador inválido.'});}
   const limit=req.query?.limit??50;
   const args=[actor,session,...(detail?[recipient]:[]),...(!single?[position,limit+1]:[])];
   try{
    const casts=args.map((_,i)=>'$'+(i+1)+(i===args.length-1&&!single?'::integer':'::bigint')).join(',');
    const result=await pool.query('SELECT * FROM public.'+fn+'('+casts+')',args);
    if(single){if(result.rows.length!==1)return reply.code(404).send({error:'Recurso indisponível.'});return pick(result.rows[0],fields[name]);}
    const items=result.rows.slice(0,limit).map(r=>pick(r,fields[name]));
    return {items,nextCursor:result.rows.length>limit?items.at(-1)[name==='scope'?'equipment_id':'id']:null};
   }catch{
    req.log.warn({component:'notifications',operation:name},'Notification read unavailable');
    return reply.code(503).send({error:'Notificações temporariamente indisponíveis.'});
   }
  });
 };
 route('/notifications/recipients','recipients','mkm_notify_api_recipients');
 route('/notifications/recipients/:id/preferences','preferences','mkm_notify_api_preferences',{detail:true,single:true});
 route('/notifications/recipients/:id/equipments','scope','mkm_notify_api_scope',{detail:true});
 route('/notifications/recipients/:id/history','history','mkm_notify_api_history',{detail:true,cursor:'before'});
 route('/notifications/recipients/:id/digests','digests','mkm_notify_api_digest_history',{detail:true,cursor:'before'});
}
module.exports=notificationReadRoutes;
