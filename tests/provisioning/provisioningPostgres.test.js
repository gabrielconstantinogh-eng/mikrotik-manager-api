const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFile,readdir}=require('node:fs/promises');
const {resolve}=require('node:path');
const {Client,Pool}=require('pg');
const {createProvisioningService}=require('../../src/modules/provisioning/provisioningService');

const url=process.env.PROVISIONING_TEST_DATABASE_URL;
test('Migration 009 e reservas concorrentes em PostgreSQL descartável',{
    skip:!url && 'Configure PROVISIONING_TEST_DATABASE_URL para um banco descartável',
    timeout:30000
},async t=>{
    const schema='test_provisioning_'+randomUUID().replaceAll('-','');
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
    for(const file of (await readdir(dir)).filter(name=>/^00[1-8]_/.test(name)).sort())
        await admin.query(await readFile(resolve(dir,file),'utf8'));
    await admin.query("INSERT INTO users(username,password_hash) VALUES ('operator','test-only')");
    await admin.query("INSERT INTO equipments(name,host,username) VALUES ('legacy','10.10.0.4','admin')");
    await admin.query(await readFile(resolve(dir,'009_device_provisioning.sql'),'utf8'));
    pool=new Pool({connectionString:url,options:'-c search_path='+schema,max:4,connectionTimeoutMillis:3000});
    const service=createProvisioningService(pool),actor={userId:'1',ipAddress:'127.0.0.1'};
    await assert.rejects(service.reserve({name:'empty'},actor),{code:'PROVISIONING_POOL_EMPTY'});
    await assert.rejects(pool.query("INSERT INTO provisioning_address_pool(address) VALUES ('10.10.0.3')"),{code:'23514'});
    await pool.query("INSERT INTO provisioning_address_pool(address) VALUES ('10.10.0.4'),('10.10.0.5'),('10.10.0.6')");
    const reservations=await Promise.all([service.reserve({name:'A'},actor),service.reserve({name:'B'},actor)]);
    assert.deepEqual(reservations.map(r=>r.address).sort(),['10.10.0.5','10.10.0.6']);
    const [a,b]=reservations;
    await assert.rejects(service.reserve({name:'full'},actor),{code:'PROVISIONING_POOL_EMPTY'});
    await assert.rejects(pool.query("INSERT INTO equipments(name,host,username) VALUES ('collision',$1,'admin')",[a.address]),{constraint:'equipments_provisioning_reserved_host'});
    await assert.rejects(pool.query("UPDATE equipments SET host=$1 WHERE name='legacy'",[b.address]),{constraint:'equipments_provisioning_reserved_host'});
    assert.equal((await service.get(a.id)).activation_token,undefined);
    assert.equal((await service.list()).items[0].token_hash,undefined);
    const key=Buffer.alloc(32,1).toString('base64');
    const input={id:a.id,token:a.activation_token,publicKey:key};
    const claims=await Promise.allSettled([service.acceptActivation(input),service.acceptActivation(input)]);
    assert.equal(claims.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(claims.filter(r=>r.status==='rejected').length,1);
    await assert.rejects(service.cancel(a.id,actor),{code:'PROVISIONING_NOT_CANCELLABLE'});
    await pool.query("UPDATE provisioning_reservations SET created_at=NOW()-INTERVAL '2 hours',token_expires_at=NOW()-INTERVAL '1 hour' WHERE id=$1",[b.id]);
    assert.equal((await service.get(b.id)).status,'expired');
    await assert.rejects(service.acceptActivation({id:b.id,token:b.activation_token,publicKey:Buffer.alloc(32,2).toString('base64')}),{code:'PROVISIONING_ACTIVATION_REJECTED'});
    await assert.rejects(service.reserve({name:'expired still reserved'},actor),{code:'PROVISIONING_POOL_EMPTY'});
    await service.cancel(b.id,actor);
    assert.equal((await service.reserve({name:'reuse'},actor)).address,b.address);
    assert.equal((await pool.query("SELECT COUNT(*)::INT AS count FROM equipments")).rows[0].count,1);
    assert.equal((await pool.query("SELECT COUNT(*)::INT AS count FROM audit_logs WHERE entity_type='provisioning'")).rows[0].count,5);
});
