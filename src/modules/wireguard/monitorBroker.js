const net=require('node:net');
const {MAX_LINE,REST_PORT,parseRequest}=require('../../integrations/routeros/monitorTunnel');

const {deploymentProfile,profileAddress}=require('../../config/deploymentProfile');

function createMonitorBroker({ authorize, profile='lab', dial = target => net.createConnection({host:target.host,port:REST_PORT,family:4,...(profile==='primary'?{localAddress:deploymentProfile(profile).source}:{})}),
    maxSessions=128, handshakeMs=4000, lifetimeMs=30000 }={}) {
    if(typeof authorize!=='function') throw new Error('Autorização obrigatória.');
    const active=new Set();
    const server=net.createServer(client=>{
        if(active.size>=maxSessions){client.on('error',()=>{});client.end('BUSY\n');return;}
        active.add(client);
        let upstream,closed=false,buffer=Buffer.alloc(0),phase='request';
        // Only an authorized, pending remote TCP connection is an equipment outage.
        const timer=setTimeout(()=>fail(phase==='connecting'?'CONNECT':'UNAVAILABLE'),handshakeMs);
        const lifetime=setTimeout(()=>finish(),lifetimeMs);
        function finish(){
            if(closed)return;
            closed=true;
            clearTimeout(timer);clearTimeout(lifetime);
            active.delete(client);
            client.destroy();upstream?.destroy();
        }
        function fail(code){
            if(closed||phase==='failed')return;
            clearTimeout(timer);
            upstream?.destroy();
            if(phase==='stream'){finish();return;}
            phase='failed';
            client.end(code+'\n',finish);
        }
        client.on('error',finish);
        client.once('close',finish);
        client.once('end',finish);
        client.on('data',onData);
        async function onData(chunk){
            if(phase!=='request')return fail('DENIED');
            buffer=Buffer.concat([buffer,chunk]);
            if(buffer.length>MAX_LINE)return fail('DENIED');
            const nl=buffer.indexOf(10);
            if(nl<0)return;
            if(nl!==buffer.length-1||buffer.some(byte=>byte>127))return fail('DENIED');
            let target;
            try{target=parseRequest(buffer.toString('ascii'),profile);}catch{return fail('DENIED');}
            phase='authorizing';client.pause();
            try {
                if(await authorize(target)!==true)return fail('DENIED');
                if(closed||phase!=='authorizing')return;
                phase='connecting';
                upstream=dial(target);
                upstream.once('error',()=>fail(phase==='connecting'?'CONNECT':'UNAVAILABLE'));
                upstream.once('close',hadError=>{
                    if(phase==='stream'){
                        if(hadError)finish();else client.end();
                    }else if(phase==='connecting')fail('CONNECT');
                });
                upstream.once('connect',()=>{
                    if(closed||phase!=='connecting'){upstream.destroy();return;}
                    clearTimeout(timer);
                    phase='stream';
                    client.removeListener('data',onData);
                    client.write('OK\n');
                    client.pipe(upstream);
                    upstream.pipe(client);
                    client.resume();
                });
            } catch {fail('UNAVAILABLE');}
        }
    });
    server.maxConnections=maxSessions+8;
    return {server,close(){for(const socket of active)socket.destroy();server.close();}};
}

function createAuthorization(pool,{activationEnabled=false,profile='lab'}={}) {
    return async ({id,host,activation})=>{
        try{profileAddress(profile,host);}catch{return false;}
        if(activation===true){
            if(!activationEnabled)return false;
            const result=await pool.query('SELECT public.mkm_activation_transport_allowed($1::bigint,$2::text) AS allowed',[id,host]);
            return result.rows[0]?.allowed===true;
        }
        const result=await pool.query(
            "SELECT 1 FROM equipments e JOIN monitoring_settings m ON m.equipment_id=e.id JOIN provisioning_reservations r ON r.id=e.provisioning_reservation_id JOIN provisioning_wireguard_peers w ON w.reservation_id=r.id JOIN provisioning_address_pool p ON p.address=r.address WHERE e.id=$1 AND e.host=$2 AND host(r.address)=$2 AND m.enabled AND m.rest_port=8443 AND r.state='key_received' AND w.desired_state='present' AND w.observed_state='installed' AND p.enabled",
            [id,host]);
        return result.rowCount===1;
    };
}
module.exports={createMonitorBroker,createAuthorization};
