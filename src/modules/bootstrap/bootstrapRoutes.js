const {createActivationService}=require('./activationService');
const {createProvisioningService}=require('../provisioning/provisioningService');
const {createBootstrapService,createProofService}=require('./bootstrapService');
const {bootstrapConfig,generateRouterScript}=require('./routerScript');
const {newMonitorCredential,storeMonitorCredential}=require('./certificateDelivery');
const {encryptPassword}=require('../../shared/security/credentialEncryptionService');
const {ProvisioningError}=require('../provisioning/provisioningValidation');
const id={type:'string',pattern:'^[1-9][0-9]{0,18}$'};
const token={type:'string',pattern:'^[A-Za-z0-9_-]{43}$'};
const body=properties=>({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
function safe(handler){
    return async (request,reply)=>{
        reply.header('Cache-Control','no-store');
        try{return await handler(request,reply);}
        catch(e){
            if(e instanceof ProvisioningError)return reply.code(e.statusCode).send({error:e.code});
            // No request bodies, token values or SQL error details.
            return reply.code(503).send({error:'BOOTSTRAP_UNAVAILABLE'});
        }
    };
}
module.exports=async function bootstrapRoutes(app,{pool,config=bootstrapConfig(process.env),operatorIds=process.env.PROVISIONING_USER_IDS||'',service=createBootstrapService(pool,config),provisioning=createProvisioningService(pool),activationEnabled=process.env.MKM_ACTIVATION_ENABLED==='1',activationService=createActivationService(pool)}={}){
    app.addHook('onRequest',async(request,reply)=>{reply.header('Cache-Control','no-store');});
    const operators=new Set(operatorIds.split(',').map(s=>s.trim()).filter(Boolean));
    const operator=handler=>safe((request,reply)=>{
        if(!operators.has(String(request.user?.sub)))return reply.code(403).send({error:'BOOTSTRAP_DENIED'});
        return handler(request,reply);
    });
    const opts=(schema,max=10,authenticated=true)=>({schema,bodyLimit:2048,logLevel:'silent',
        ...(authenticated?{preHandler:app.authenticate}:{}),
        config:{rateLimit:{max,timeWindow:'1 minute',hook:'preHandler',
            keyGenerator:request=>authenticated?String(request.user?.sub??request.ip):request.ip}}});
    app.post('/provisioning/bootstrap/scripts',opts({body:{type:'object',additionalProperties:false,required:['name'],properties:{
        name:{type:'string',minLength:1,maxLength:150},description:{type:'string',maxLength:2000}}}}),operator(async(request,reply)=>{
        const actor={userId:String(request.user.sub),ipAddress:request.ip};
        const credential=config.delivery?newMonitorCredential(encryptPassword):null;
        const reservation=await provisioning.reserve(request.body,actor,credential?{
            afterReserve:(client,row)=>storeMonitorCredential(client,row.id,credential.encrypted)
        }:undefined);
        const script=generateRouterScript(reservation,config,undefined,credential?.password);
        const {activation_token,...metadata}=reservation;
        return reply.code(201).send({...metadata,script});
    }));
    app.post('/provisioning/bootstrap/claim',opts({body:body({id,token,proofToken:token,publicKey:{type:'string',minLength:44,maxLength:44}})},30,false),
        safe(async(request,reply)=>reply.code(201).send(await service.claim(request.body))));
    app.get('/provisioning/bootstrap/:id',opts({params:body({id})},30),operator(async(request,reply)=>{
        const result=await service.status(request.params.id);
        return result??reply.code(404).send({error:'NOT_FOUND'});
    }));
    if(activationEnabled){
        app.post('/provisioning/bootstrap/:id/activate',opts({params:body({id})},10),operator(async(request,reply)=>{
            if(request.body!=null&&(typeof request.body!=='object'||Array.isArray(request.body)||Object.keys(request.body).length!==0))
                return reply.code(400).send({error:'INVALID_ACTIVATION_INPUT'});
            return activationService.activate(request.params.id,String(request.user.sub));
        }));
    }
    app.post('/provisioning/bootstrap/:id/abort',opts({params:body({id})}),operator(async(request,reply)=>{
        return await service.abort(request.params.id,String(request.user.sub))?{status:'aborted'}:reply.code(409).send({error:'BOOTSTRAP_NOT_ABORTABLE'});
    }));
};
module.exports.proofRoutes=async function proofRoutes(app,{pool,prove=createProofService(pool),delivery=null,enrollment=null}={}){
    app.addHook('onRequest',async(request,reply)=>{reply.header('Cache-Control','no-store');});
    app.post('/proof',{bodyLimit:1024,logLevel:'silent',schema:{body:body({id,proofToken:token})},
        config:{rateLimit:{max:30,timeWindow:'1 minute'}}},safe(request=>prove(request.body,request.raw.socket.remoteAddress)));
    if(enrollment){
        app.post('/maintenance-key',{bodyLimit:1024,logLevel:'silent',schema:{body:body({id,proofToken:token})},config:{rateLimit:{max:30,timeWindow:'1 minute'}}},safe(request=>enrollment(request.body,request.raw.socket.remoteAddress)));
    }
    if(delivery){
        app.post('/certificate',{bodyLimit:12288,logLevel:'silent',schema:{body:body({id,proofToken:token,csr:{type:'string',minLength:100,maxLength:8192}})},config:{rateLimit:{max:30,timeWindow:'1 minute'}}},safe(request=>delivery.submit(request.body,request.raw.socket.remoteAddress)));
        app.post('/rest-report',{bodyLimit:1024,logLevel:'silent',schema:{body:body({id,proofToken:token,fingerprint:{type:'string',pattern:'^[a-f0-9]{64}$'}})},config:{rateLimit:{max:10,timeWindow:'1 minute'}}},safe(request=>delivery.report(request.body,request.raw.socket.remoteAddress)));
    }
};
