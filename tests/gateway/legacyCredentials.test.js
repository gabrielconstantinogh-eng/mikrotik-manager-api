'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const Fastify=require('fastify');
const pool=require('../../src/config/database');
const service=require('../../src/modules/equipments/equipmentService');
const routes=require('../../src/modules/equipments/equipmentRoutes');

test('inventory API refuses password fields and retires the credential route without database access',async t=>{
 const app=Fastify({logger:false});
 t.after(()=>app.close());
 app.decorate('authenticate',async (req,reply)=>{
  if(req.headers.authorization!=='Bearer fixture')return reply.code(401).send({error:'Unauthorized'});
  req.user={sub:'1'};
 });
 const originalQuery=pool.query, originalConnect=pool.connect;
 pool.query=pool.connect=()=>assert.fail('credential request must not access DB');
 t.after(()=>{pool.query=originalQuery;pool.connect=originalConnect;});
 await app.register(routes);
 const headers={authorization:'Bearer fixture'};
 const credentials=await app.inject({method:'GET',url:'/equipments/3/credentials',headers});
 assert.equal(credentials.statusCode,410);
 assert.equal(credentials.headers['cache-control'],'no-store');
 assert.deepEqual(Object.keys(credentials.json()),['error']);
 assert.equal((await app.inject({method:'GET',url:'/equipments/3/credentials'})).statusCode,401);
 for(const password of ['fixture-secret','',null,123]){
  for(const [method,url,payload] of [['POST','/equipments',{name:'Fixture',host:'192.0.2.4',username:'operator',password}],['PUT','/equipments/3',{name:'Fixture',password}]]){
   const res=await app.inject({method,url,headers,payload});
   assert.equal(res.statusCode,400);
   assert.ok(!res.body.includes('fixture-secret'));
  }
 }
 assert.equal(service.getEquipmentCredentials,undefined);
 const actor={userId:'1'};
 await assert.rejects(service.createEquipment({name:'Fixture',host:'192.0.2.4',username:'operator',password:'fixture-secret'},actor),/Campo não permitido/);
});

test('inventory create and metadata update do not query or write password columns',async t=>{
 const calls=[];
 const row={id:'3',name:'Fixture',host:'192.0.2.4',port:8291,username:'operator',description:'',favorite:false,provisioning_reservation_id:null};
 const original=pool.connect;
 pool.connect=async()=>({
  async query(sql,args){calls.push({sql,args});return {rows:[row]};},
  release(){}
 });
 t.after(()=>{pool.connect=original;});
 const actor={userId:'1'};
 const result=await service.createEquipment({name:row.name,host:row.host,username:row.username},actor);
 assert.equal(result.id,'3');
 await service.updateEquipment('3',{favorite:true},actor);
 await assert.rejects(service.updateEquipment('3',{password:null},actor),/Campo não permitido/);
 assert.ok(calls.every(({sql})=>!/password_ciphertext|password_nonce|password_auth_tag/.test(sql)));
 assert.ok(calls.some(({sql})=>/INSERT INTO equipments/.test(sql)));
 assert.ok(calls.some(({sql})=>/UPDATE equipments/.test(sql)));
});
