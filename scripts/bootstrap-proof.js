const Fastify=require('fastify');
const fs=require('node:fs');
const rateLimit=require('@fastify/rate-limit');
const {Pool}=require('pg');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {proofRoutes}=require('../src/modules/bootstrap/bootstrapRoutes');
async function main(){
    if(process.env.MKM_BOOTSTRAP_PROOF_ENABLED!=='1')return;
    // Never bind to the legacy hub even if it has the same IP.
    const current=fs.statSync('/proc/self/ns/net');
    const expected=fs.statSync('/run/netns/mkm-vpn');
    const initial=fs.statSync('/proc/1/ns/net');
    if(current.dev!==expected.dev||current.ino!==expected.ino||
        (current.dev===initial.dev&&current.ino===initial.ino))throw Error('INVALID_NAMESPACE');
    const pool=new Pool({...agentDatabaseConfig({
        WIREGUARD_AGENT_DB_SOCKET:process.env.MKM_BOOTSTRAP_DB_SOCKET,
        WIREGUARD_AGENT_DB_NAME:process.env.MKM_BOOTSTRAP_DB_NAME,
        WIREGUARD_AGENT_DB_PORT:process.env.MKM_BOOTSTRAP_DB_PORT
    }),user:'mkm_bootstrap_proof',max:2,statement_timeout:3000});
    pool.on('error',()=>{console.error('Bootstrap proof: DB indisponível.');});
    const app=Fastify({logger:false,trustProxy:false,bodyLimit:1024,requestTimeout:5000,connectionTimeout:5000});
    await app.register(rateLimit,{global:false});
    await app.register(proofRoutes,{pool});
    const close=async()=>{await app.close();await pool.end();};
    process.once('SIGTERM',()=>void close());process.once('SIGINT',()=>void close());
    try{await app.listen({host:'10.10.0.1',port:8787});console.log('Bootstrap proof pronto.');}
    catch(e){await close();throw e;}
}
main().catch(()=>{console.error('Bootstrap proof: inicialização recusada.');process.exitCode=1;});
