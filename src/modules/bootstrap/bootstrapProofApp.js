const Fastify=require('fastify');
const rateLimit=require('@fastify/rate-limit');
const {proofRoutes}=require('./bootstrapRoutes');

// Short requests only; no persistent streams or upgraded connections.
// Closing destroys HTTP sockets, then the runner drains its PostgreSQL pool.
async function createProofApp({pool,prove,delivery,enrollment}={}){
    const app=Fastify({logger:false,trustProxy:false,bodyLimit:12288,
        requestTimeout:5000,connectionTimeout:5000,keepAliveTimeout:1000,
        maxRequestsPerSocket:1,forceCloseConnections:true});
    await app.register(rateLimit,{global:false});
    await app.register(proofRoutes,{pool,prove,delivery,enrollment});
    return app;
}
module.exports={createProofApp};
