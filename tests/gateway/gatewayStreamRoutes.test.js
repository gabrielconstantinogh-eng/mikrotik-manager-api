'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const Fastify=require('fastify');
const jwt=require('@fastify/jwt');
const rateLimit=require('@fastify/rate-limit');
const wsPlugin=require('@fastify/websocket');
const WebSocket=require('ws');
const net=require('node:net');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {issueGatewayTicket}=require('../../src/modules/gateway/gatewayContract');
const {gatewayStreamRoutes,websocketOptions,PATH,SUBPROTOCOL,MAX_FRAME,MAX_CONNECTIONS}=
    require('../../src/modules/gateway/gatewayStreamRoutes');

async function waitFor(fn,label='condition') {
    const deadline=Date.now()+3000;
    while(Date.now()<deadline) {
        if(fn()) return;
        await delay(10);
    }
    assert.fail('timeout: '+label);
}

async function fixture(t,options={}) {
    const app=Fastify();
    const clients=new Set(), peers=new Set(), calls=[];
    const echo=net.createServer(s=>{
        peers.add(s);
        s.on('error',()=>{});
        s.once('close',()=>peers.delete(s));
        s.pipe(s);
    });
    echo.listen(0,'127.0.0.1');
    await once(echo,'listening');
    t.after(async()=>{
        for(const c of clients)c.terminate();
        await app.close();
        for(const s of peers)s.destroy();
        await new Promise(resolve=>echo.close(resolve));
    });
    await app.register(jwt,{secret:'test-only-'.repeat(8)});
    await app.register(rateLimit,{global:false});
    app.decorate('authenticate',async(req,reply)=>{
        try {
            await req.jwtVerify();
            if(req.user.sid==='999')return reply.code(401).send({error:'unauthorized'});
        } catch {return reply.code(401).send({error:'unauthorized'});}
    });
    await app.register(wsPlugin,websocketOptions());
    await app.register(gatewayStreamRoutes,{frontend:{
        async open(request) {
            calls.push(request);
            if(options.open)return options.open(request);
            const s=net.connect(echo.address().port,'127.0.0.1');
            s.on('error',()=>{});
            s.pause();
            await once(s,'connect');
            return s;
        }
    }});
    await app.listen({port:0,host:'127.0.0.1'});
    const url='ws://127.0.0.1:'+app.server.address().port;
    const token=(sub='1',sid='2')=>app.jwt.sign({sub,sid});
    const defaultHeaders=()=>({authorization:'Bearer '+token(),
        'x-mkm-gateway-ticket':issueGatewayTicket().ticket});
    function create({path=PATH,protocol=SUBPROTOCOL,headers=defaultHeaders()}={}) {
        const c=new WebSocket(url+path,protocol,{headers,handshakeTimeout:2000,perMessageDeflate:false});
        const messages=[];
        clients.add(c);
        c.on('error',()=>{});
        c.once('close',()=>clients.delete(c));
        c.on('message',(data,binary)=>messages.push({data,binary}));
        return {c,messages};
    }
    async function rejected(options,expected) {
        const {c}=create(options);
        const status=await new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>reject(Error('upgrade timeout')),3000);
            c.once('unexpected-response',(_request,res)=>{
                clearTimeout(timer);
                res.resume();
                resolve(res.statusCode);
            });
            c.once('open',()=>{clearTimeout(timer);reject(Error('unexpected upgrade'));});
            c.once('error',err=>{clearTimeout(timer);reject(err);});
        });
        c.terminate();
        assert.equal(status,expected);
    }
    return {app,clients,peers,calls,token,defaultHeaders,create,rejected};
}
async function opened(f,options) {
    const x=f.create(options);
    await once(x.c,'open');
    return x;
}
async function ready(f,options) {
    const x=await opened(f,options);
    await waitFor(()=>x.messages.length>0,'READY');
    assert.equal(x.messages[0].binary,false);
    assert.equal(x.messages[0].data.toString(),'READY');
    return x;
}

test('WebSocket upgrade authenticates session before opening broker and rejects URL/browser credentials',async t=>{
    const f=await fixture(t);
    const h=f.defaultHeaders();
    await f.rejected({headers:{...h,authorization:'Bearer a.b.c'}},401);
    await f.rejected({headers:{...h,authorization:'Bearer '+f.token('1','999')}},401);
    await f.rejected({headers:{...h,authorization:'Bearer '+f.token('01','2')}},401);
    for(const options of [
        {headers:{...h,authorization:undefined}},
        {headers:{...h,'x-mkm-gateway-ticket':'bad'}},
        {headers:{...h,origin:'https://untrusted.example'}},
        {headers:{...h,cookie:'session=bad'}},
        {path:PATH+'?ticket=bad',headers:h},
        {protocol:'other',headers:h}
    ]) {
        if(options.headers?.authorization===undefined && options.headers){
            delete options.headers.authorization;
        }
        await f.rejected(options,400);
    }
    assert.equal(f.calls.length,0);
});

test('WebSocket stream preserves binary bytes and verified actor identity',async t=>{
    const f=await fixture(t);
    const ticket=issueGatewayTicket().ticket;
    const {c,messages}=await ready(f,{headers:{
        authorization:'Bearer '+f.token('7','8'),'x-mkm-gateway-ticket':ticket,
        'x-user-id':'999','x-target-host':'127.0.0.2'
    }});
    assert.deepEqual(f.calls[0].actor,{sub:'7',sid:'8'});
    assert.equal(f.calls[0].ticket,ticket);
    assert.equal(c.protocol,SUBPROTOCOL);
    const data=Buffer.from([0,255,17,13,10,42]);
    c.send(data);
    await waitFor(()=>messages.length===2,'binary echo');
    assert.equal(messages[1].binary,true);
    assert.deepEqual(messages[1].data,data);
    const done=once(c,'close');
    c.close();
    await done;
    await waitFor(()=>f.peers.size===0,'upstream closure');
});

test('WebSocket rejects bytes before broker readiness and aborts pending claim',async t=>{
    let aborted=false;
    const f=await fixture(t,{open:({signal})=>new Promise((resolve,reject)=>{
        const abort=()=>{aborted=true;reject(Error('aborted'));};
        if(signal.aborted)abort();
        else signal.addEventListener('abort',abort,{once:true});
    })});
    const {c,messages}=await opened(f);
    const done=once(c,'close');
    c.send(Buffer.from([1,2,3]));
    await done;
    await waitFor(()=>aborted,'pending cancellation');
    assert.equal(messages.length,0);
    assert.equal(f.calls.length,1);
});

test('WebSocket closes both directions for broker denial, text or oversized payload',async t=>{
    const denied=await fixture(t,{open:async()=>{throw Error('private diagnostic');}});
    const x=denied.create();
    await waitFor(()=>x.c.readyState===WebSocket.CLOSED,'broker denial');
    assert.equal(x.messages.length,0);
    const f=await fixture(t);
    for(const input of ['not binary',Buffer.alloc(MAX_FRAME+1,1)]) {
        const {c}=await ready(f);
        c.send(input);
        await waitFor(()=>c.readyState===WebSocket.CLOSED,'invalid payload closure');
        await waitFor(()=>f.peers.size===0,'upstream closure');
    }
});

test('WebSocket enforces authenticated issuance-style rate limit and active session cap',async t=>{
    const f=await fixture(t);
    const openedClients=[];
    for(let i=1;i<=MAX_CONNECTIONS;i++){
        const x=await ready(f,{headers:{authorization:'Bearer '+f.token(String(i),'2'),
            'x-mkm-gateway-ticket':issueGatewayTicket().ticket}});
        openedClients.push(x.c);
    }
    const extra=f.create({headers:{authorization:'Bearer '+f.token('99','2'),
        'x-mkm-gateway-ticket':issueGatewayTicket().ticket}});
    await waitFor(()=>extra.c.readyState===WebSocket.CLOSED,'capacity denial');
    assert.equal(f.calls.length,MAX_CONNECTIONS);
    for(const c of openedClients)c.terminate();
    await waitFor(()=>f.peers.size===0,'capacity drained');
    for(let i=0;i<10;i++){
        const x=await ready(f,{headers:{authorization:'Bearer '+f.token('100','2'),
            'x-mkm-gateway-ticket':issueGatewayTicket().ticket}});
        const done=once(x.c,'close');x.c.close();await done;
    }
    await f.rejected({headers:{authorization:'Bearer '+f.token('100','2'),
        'x-mkm-gateway-ticket':issueGatewayTicket().ticket}},429);
    assert.equal(f.calls.length,MAX_CONNECTIONS+10);
});

test('Fastify shutdown terminates upgraded connection and destroys upstream socket',async t=>{
    const f=await fixture(t);
    const {c}=await ready(f);
    await f.app.close();
    await waitFor(()=>c.readyState===WebSocket.CLOSED && f.peers.size===0,'shutdown');
});
