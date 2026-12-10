const Fastify=require('fastify');
const rateLimit=require('@fastify/rate-limit');
const {ProvisioningError}=require('../provisioning/provisioningValidation');
const {createRenewalRequests}=require('./renewalRequests');
const {createRenewalDelivery}=require('./renewalDelivery');
const {address}=require('../wireguard/wireguardAdapter');
const allowedErrors=new Map([['RENEWAL_DENIED',403],['INVALID_CSR',400],['CSR_CONFLICT',409]]);
async function createRenewalApp({pool,enabled=false,maxPerMinute=30,profile='lab'}={}){
    const app=Fastify({logger:false,trustProxy:false,bodyLimit:12288,
        requestTimeout:5000,connectionTimeout:5000,keepAliveTimeout:1000,
        maxRequestsPerSocket:1,forceCloseConnections:true});
    app.addHook('onRequest',async(req,reply)=>{reply.header('Cache-Control','no-store');});
    app.setErrorHandler((error,req,reply)=>{
        const status=error instanceof ProvisioningError?allowedErrors.get(error.code):undefined;
        if(status)return reply.code(status).send({error:error.code});
        if([400,413,415,429].includes(error.statusCode))
            return reply.code(error.statusCode).send({error:'RENEWAL_REQUEST_REJECTED'});
        return reply.code(503).send({error:'RENEWAL_UNAVAILABLE'});
    });
    app.setNotFoundHandler((req,reply)=>reply.code(404).send({error:'NOT_FOUND'}));
    if(!enabled)return app;
    await app.register(rateLimit,{global:true,max:maxPerMinute,timeWindow:'1 minute',
        keyGenerator:req=>req.raw.socket.remoteAddress||'unknown'});
    const requests=createRenewalRequests(pool,{enabled:true,profile});
    const delivery=createRenewalDelivery(pool,{enabled:true,profile});
    const bind=(method,limit)=>({bodyLimit:limit,handler:async(req,reply)=>{
        const source=req.raw.socket.remoteAddress;
        try{address(source,profile);}catch{return reply.code(403).send({error:'RENEWAL_DENIED'});}
        if(typeof req.headers['content-type']!=='string'||
            req.headers['content-type'].split(';')[0].trim().toLowerCase()!=='application/json')
            return reply.code(415).send({error:'RENEWAL_REQUEST_REJECTED'});
        return method(req.body,source);
    }});
    app.route({method:'POST',url:'/renewal/discover',...bind(requests.discover,1024)});
    app.route({method:'POST',url:'/renewal/csr',...bind(requests.submit,12288)});
    app.route({method:'POST',url:'/renewal/poll',...bind(delivery.poll,1024)});
    return app;
}
module.exports={createRenewalApp};
