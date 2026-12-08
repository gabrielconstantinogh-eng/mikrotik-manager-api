const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFile,readdir}=require('node:fs/promises');
const {resolve}=require('node:path');
const {Client,Pool}=require('pg');
const {createProvisioningService}=require('../../src/modules/provisioning/provisioningService');
const {changeDesired,withAgentLock}=require('../../src/modules/wireguard/wireguardRepository');
const {reconcileAll}=require('../../src/modules/wireguard/wireguardAgent');
const {createWireguardAdapter}=require('../../src/modules/wireguard/wireguardAdapter');
const url=process.env.PROVISIONING_TEST_DATABASE_URL;

test('Migration 010, intenção persistente, exclusão de agentes e revogação em PostgreSQL',{
    skip:!url && 'Configure PROVISIONING_TEST_DATABASE_URL para PostgreSQL descartável',
    timeout:30000
},async t=>{
    const schema='test_wg_'+randomUUID().replaceAll('-','');
    const admin=new Client({connectionString:url,connectionTimeoutMillis:3000});
    await admin.connect();
    let pool;
    t.after(async()=>{
        try{
            if(pool) await pool.end();
            await admin.query('ROLLBACK');
            await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
        }finally{await admin.end();}
    });
    await admin.query('CREATE SCHEMA '+schema);
    await admin.query('SET search_path TO '+schema);
    const dir=resolve(__dirname,'../../migrations');
    for(const file of (await readdir(dir)).filter(n=>/^00[1-9]_|^010_/.test(n)).sort()){
        await admin.query(await readFile(resolve(dir,file),'utf8'));
    }
    await admin.query("INSERT INTO users(username,password_hash) VALUES('operator','test-only')");
    await admin.query("INSERT INTO provisioning_address_pool(address) VALUES('10.10.0.4')");
    pool=new Pool({connectionString:url,options:'-c search_path='+schema,max:4,connectionTimeoutMillis:3000});
    const service=createProvisioningService(pool);
    const r=await service.reserve({name:'lab'},{userId:'1'});
    const input={reservationId:r.id,actorId:'1',desired:'present'};
    await assert.rejects(changeDesired(pool,input),{code:'INVALID_RESERVATION_STATE'});
    const peer=Buffer.alloc(32,2).toString('base64'),hub=Buffer.alloc(32,1).toString('base64');
    await service.acceptActivation({id:r.id,token:r.activation_token,publicKey:peer});
    assert.equal(await changeDesired(pool,input),true);
    assert.equal(await changeDesired(pool,input),false);
    const read=async()=>(await pool.query('SELECT * FROM provisioning_wireguard_peers WHERE reservation_id=$1',[r.id])).rows[0];
    const peers=new Map();
    const wg=createWireguardAdapter({name:'mkm-lab',hubPublicKey:hub,run:async args=>{
        if(args[0]==='show') return args[2]==='public-key'?hub:
            [...peers].map(([k,v])=>k+'\t'+v).join('\n');
        if(args[4]==='remove') peers.delete(args[3]);
        else {
            assert.ok((await read()).claimed_at,'claim deve estar confirmada antes do comando');
            peers.set(args[3],args[5]);
        }
        return '';
    }});
    const run=()=>withAgentLock(pool,(repo,check)=>reconcileAll({repo,wg,check}));
    await withAgentLock(pool,async(repo,check)=>{
        assert.deepEqual(await run(),{busy:true});
        await reconcileAll({repo,wg,check});
    });
    assert.equal((await read()).observed_state,'installed');
    peers.clear();
    await run();
    assert.equal(peers.get(peer),'10.10.0.4/32');
    assert.equal(await changeDesired(pool,{...input,desired:'absent'}),true);
    await run();
    assert.equal((await read()).observed_state,'absent');
    assert.equal(peers.size,0);
    assert.equal(await changeDesired(pool,input),false);
    await assert.rejects(service.reserve({name:'not recycled'},{userId:'1'}),{code:'PROVISIONING_POOL_EMPTY'});
    const count=await pool.query("SELECT COUNT(*)::int AS count FROM audit_logs WHERE action IN ('provisioning.peer_requested','provisioning.peer_revocation_requested')");
    assert.equal(count.rows[0].count,2);
});
