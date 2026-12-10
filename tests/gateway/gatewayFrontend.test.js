'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const net=require('node:net');
const {once}=require('node:events');
const {mkdtemp,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {issueGatewayTicket}=require('../../src/modules/gateway/gatewayContract');
const {parseHandshake}=require('../../src/modules/gateway/gatewayTransportProtocol');
const {encodeBrokerHandshake,assertBrokerSocket,createGatewayFrontend}=
    require('../../src/modules/gateway/gatewayFrontend');

const {ticket}=issueGatewayTicket(),actor={sub:'1',sid:'2'};

test('frontend encodes only verified actor IDs and a canonical ticket',()=>{
    assert.deepEqual(parseHandshake(encodeBrokerHandshake({...actor,host:'evil'},ticket)),
        {actorId:'1',authSessionId:'2',ticket});
    for(const bad of [{sub:1,sid:'2'},{sub:'01',sid:'2'},{sub:'1',sid:'2\n'}]){
        assert.throws(()=>encodeBrokerHandshake(bad,ticket));
    }
    assert.throws(()=>encodeBrokerHandshake(actor,'not-ticket'));
});

test('frontend requires root-owned socket, exact permissions and authorized group',()=>{
    const meta={uid:0,gid:123,mode:0o140660,isSocket:()=>true};
    const options={stat:()=>meta,groups:[2,123]};
    assert.doesNotThrow(()=>assertBrokerSocket('/test',options));
    assert.throws(()=>assertBrokerSocket('/test',{...options,groups:[2]}));
    for(const bad of [{uid:1},{mode:0o140666},{isSocket:()=>false}]){
        assert.throws(()=>assertBrokerSocket('/test',{...options,stat:()=>({...meta,...bad})}));
    }
});

async function fixture(t,respond,timeoutMs=1000){
    const dir=await mkdtemp(join(tmpdir(),'mkm-gateway-front-'));
    const path=join(dir,'broker.sock');
    const sockets=new Set();
    const server=net.createServer(s=>{
        sockets.add(s);
        s.on('error',()=>{});
        s.once('close',()=>sockets.delete(s));
        let input=Buffer.alloc(0);
        function receive(chunk){
            input=Buffer.concat([input,chunk]);
            if(!input.includes(10))return;
            s.removeListener('data',receive);
            respond(s,input);
        }
        s.on('data',receive);
    });
    const ready=once(server,'listening');
    server.listen(path);
    await ready;
    t.after(async()=>{
        for(const s of sockets)s.destroy();
        await new Promise(resolve=>server.close(resolve));
        await rm(dir,{recursive:true,force:true});
    });
    return createGatewayFrontend({socketPath:path,checkSocket:()=>{},timeoutMs});
}

test('frontend waits for fragmented acknowledgement and preserves binary data',async t=>{
    const banner=Buffer.from([0,255,13,10,42]);
    let received;
    const front=await fixture(t,(s,input)=>{
        received=parseHandshake(input);
        s.write('O');
        setTimeout(()=>s.write(Buffer.concat([Buffer.from('K\n'),banner])),10);
    });
    const socket=await front.open({actor,ticket});
    t.after(()=>socket.destroy());
    assert.deepEqual(received,{actorId:'1',authSessionId:'2',ticket});
    let bytes=socket.read(banner.length);
    if(bytes===null){
        await once(socket,'readable');
        bytes=socket.read(banner.length);
    }
    assert.deepEqual(bytes,banner);
});

test('frontend rejects denial, premature EOF and timeout without retries',async t=>{
    for(const reply of ['NO\n','O',null]){
        let calls=0;
        const front=await fixture(t,s=>{calls++;if(reply!==null)s.end(reply);},100);
        await assert.rejects(front.open({actor,ticket}),/GATEWAY_FRONTEND_REFUSED/);
        assert.equal(calls,1);
    }
});

test('frontend cancellation and invalid socket metadata fail closed',async t=>{
    const controller=new AbortController();
    const front=await fixture(t,()=>controller.abort(),1000);
    await assert.rejects(front.open({actor,ticket,signal:controller.signal}),/GATEWAY_FRONTEND_REFUSED/);
    await assert.rejects(front.open({actor,ticket,signal:controller.signal}),/GATEWAY_FRONTEND_REFUSED/);
    let dialed=false;
    const denied=createGatewayFrontend({checkSocket:()=>{throw Error('wrong group');},
        connect:()=>{dialed=true;throw Error('unexpected');}});
    await assert.rejects(denied.open({actor,ticket}),/GATEWAY_FRONTEND_REFUSED/);
    assert.equal(dialed,false);
});
