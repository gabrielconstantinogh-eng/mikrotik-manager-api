const {validateId}=require('./provisioningValidation');
const {cleanupScript}=require('./decommissionCleanup');
module.exports=async function decommissionRoutes(app,{pool,operatorIds=process.env.PROVISIONING_USER_IDS||''}={}){
 const operators=new Set(operatorIds.split(',').map(x=>x.trim()).filter(Boolean));
 const params={type:'object',required:['id'],additionalProperties:false,properties:{id:{type:'string',pattern:'^[1-9][0-9]{0,18}$'}}};
 const opts=(schema,max=10)=>({schema,preHandler:app.authenticate,bodyLimit:1024,logLevel:'silent',config:{rateLimit:{max,timeWindow:'1 minute',hook:'preHandler',keyGenerator:r=>String(r.user?.sub??r.ip)}}});
 const wrap=fn=>async(req,reply)=>{
  reply.header('Cache-Control','no-store');
  if(!operators.has(String(req.user?.sub)))return reply.code(403).send({error:'DECOMMISSION_DENIED'});
  try{validateId(req.params.id);return await fn(req,reply);}catch{return reply.code(503).send({error:'DECOMMISSION_UNAVAILABLE'});}
 };
 app.post('/provisioning/decommission/:id',opts({params,body:{type:'object',additionalProperties:false,required:['mode','confirmation'],properties:{mode:{type:'string',enum:['archive','purge']},confirmation:{type:'string',maxLength:30}}}},5),wrap(async(req,reply)=>{
  const {mode,confirmation}=req.body;
  if(confirmation!==`${mode==='purge'?'EXCLUIR':'ARQUIVAR'} ${req.params.id}`)return reply.code(400).send({error:'CONFIRMATION_REQUIRED'});
  const status=(await pool.query('SELECT public.mkm_decommission_enqueue($1::bigint,$2::bigint,$3::text,$4::text) AS status',[req.params.id,String(req.user.sub),mode,confirmation])).rows[0]?.status;
  if(!['pending','isolating','archived','purged'].includes(status))return reply.code(409).send({error:'DECOMMISSION_NOT_ELIGIBLE'});
  return reply.code(202).send({id:req.params.id,status});
 }));
 app.get('/provisioning/decommission/:id',opts({params},30),wrap(async(req)=>{
  return (await pool.query('SELECT public.mkm_decommission_status($1::bigint) AS job',[req.params.id])).rows[0]?.job??{id:req.params.id,status:'not_requested'};
 }));
 app.get('/provisioning/maintenance/:id',opts({params},30),wrap(async(req)=>({id:req.params.id,enrollment:(await pool.query('SELECT public.mkm_maintenance_readiness($1::bigint) AS status',[req.params.id])).rows[0]?.status})));
 app.get('/provisioning/decommission/:id/cleanup',opts({params},5),wrap(async(req,reply)=>{
  const target=(await pool.query('SELECT public.mkm_decommission_cleanup($1::bigint) AS target',[req.params.id])).rows[0]?.target;
  if(!target||target.id!==req.params.id)return reply.code(409).send({error:'ISOLATION_NOT_CONFIRMED'});
  return {id:req.params.id,script:cleanupScript(target)};
 }));
};
