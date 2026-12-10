'use strict';
// Disposable fixture only. Uses the real routes with a minimal lab auth hook.
const Fastify = require('fastify');
const jwt = require('@fastify/jwt');
const rateLimit = require('@fastify/rate-limit');
const {Pool} = require('pg');
const {createHmac,randomBytes} = require('node:crypto');
const https = require('node:https');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const {once} = require('node:events');
const gatewayRoutes = require('../../src/modules/gateway/gatewayRoutes');
const {gatewayStreamRoutes,websocketOptions} = require('../../src/modules/gateway/gatewayStreamRoutes');

const secret = process.env.MKM_WSS_FIXTURE_SECRET;
if (!secret || !/^[a-f0-9]{128}$/.test(secret)) throw Error('fixture secret required');

async function server() {
    assert.equal(process.getuid(),1);
    const pool = new Pool({host:'/run/postgresql',port:5432,
        database:'mkm_gateway_test',user:'mkm_gateway_lab_api',max:2,
        statement_timeout:1500,connectionTimeoutMillis:1500});
    const app = Fastify({logger:false,trustProxy:false});
    await app.register(jwt,{secret});
    await app.register(rateLimit,{global:false});
    app.decorate('authenticate',async(req,reply)=>{
        try {
            await req.jwtVerify();
            const r=await pool.query(
                'SELECT 1 FROM public.user_sessions s JOIN public.users u ON u.id=s.user_id WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.is_active',
                [req.user.sid,req.user.sub]);
            if(r.rowCount!==1) return reply.code(401).send({error:'unauthorized'});
        } catch {return reply.code(401).send({error:'unauthorized'});}
    });
    await app.register(require('@fastify/websocket'),websocketOptions());
    await app.register(gatewayRoutes,{pool});
    await app.register(gatewayStreamRoutes);
    await app.listen({host:'127.0.0.1',port:13001});
    console.log('WSS_FIXTURE_API_READY');
    process.once('SIGTERM',async()=>{
        await app.close();
        await pool.end();
    });
}

function sign() {
    const part=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
    const payload=part({alg:'HS256',typ:'JWT'})+'.'+part({
        sub:'1',sid:'2',exp:Math.floor(Date.now()/1000)+60});
    return payload+'.'+createHmac('sha256',secret).update(payload).digest('base64url');
}
function request(ca,token) {
    return new Promise((resolve,reject)=>{
        const body=JSON.stringify({equipmentId:'1',protocol:'winbox'});
        const req=https.request({hostname:'127.0.0.1',port:14443,path:'/gateway/tickets',
            method:'POST',ca,rejectUnauthorized:true,timeout:3000,
            headers:{authorization:'Bearer '+token,'content-type':'application/json',
                'content-length':Buffer.byteLength(body)}},res=>{
            const chunks=[];
            res.on('data',c=>chunks.push(c));
            res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks))}));
            res.on('error',reject);
        });
        req.on('timeout',()=>req.destroy(Error('timeout')));
        req.on('error',reject);
        req.end(body);
    });
}
async function client() {
    const ca=fs.readFileSync(process.argv[3]);
    const token=sign();
    // Same server must be refused without its disposable trust anchor.
    await assert.rejects(request(undefined,token),err=>
        ['DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(err.code));
    const denied=await request(ca,'invalid');
    assert.equal(denied.status,401);
    const {status,body}=await request(ca,token);
    assert.equal(status,201);
    assert.match(body.id,/^[1-9][0-9]*$/);
    const ws=new WebSocket('wss://127.0.0.1:14443/gateway/stream','mkm-gateway-v1',{
        ca,rejectUnauthorized:true,followRedirects:false,perMessageDeflate:false,
        handshakeTimeout:5000,maxPayload:65536,
        headers:{authorization:'Bearer '+token,'x-mkm-gateway-ticket':body.ticket}
    });
    ws.on('error',()=>{});
    const payload=randomBytes(48000);
    try {
        await new Promise((resolve,reject)=>{
            let ready=false;
            const chunks=[];
            const timer=setTimeout(()=>fail(Error('stream timeout')),15000);
            function fail(err) {clearTimeout(timer);reject(err);}
            ws.once('error',fail);
            ws.once('close',()=>fail(Error('early close')));
            ws.on('message',(data,binary)=>{
                try {
                    if(!ready) {
                        assert.equal(binary,false);
                        assert.equal(data.toString(),'READY');
                        ready=true;
                        ws.send(payload,{binary:true});
                        return;
                    }
                    assert.equal(binary,true);
                    chunks.push(data);
                    const result=Buffer.concat(chunks);
                    if(result.length>=payload.length) {
                        assert.deepEqual(result,payload);
                        clearTimeout(timer);
                        resolve();
                    }
                } catch(err){fail(err);}
            });
        });
        const done=once(ws,'close');
        ws.close();
        await done;
        console.log('WSS_FIXTURE_SESSION='+body.id);
    } finally {ws.terminate();}
}
const run=process.argv[2]==='server'?server:process.argv[2]==='client'?client:null;
if(!run) throw Error('invalid fixture mode');
run().catch(()=>{console.error('WSS_FIXTURE_FAILED');process.exit(1);});
