'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Fastify=require('fastify');
const routes=require('../../src/modules/notifications/notificationConfigRoutes');
async function appFor(t,query){
 const app=Fastify();t.after(()=>app.close());
 app.decorate('authenticate',async(req,reply)=>{if(req.headers.authorization!=='Bearer fixture')return reply.code(401).send();req.user={sub:'12',sid:'34'};});
 await app.register(routes,{pool:{query}});return app;
}
const root='/notifications/recipients/56',headers={authorization:'Bearer fixture'};
test('state mutation binds actor and session from authentication',async t=>{
 const app=await appFor(t,async(sql,args)=>{assert.match(sql,/mkm_notify_api_state/);assert.deepEqual(args,['12','34','56','disable']);return {rows:[{status:'updated'}]};});
 const r=await app.inject({method:'PATCH',url:root+'/state',headers,payload:{enabled:false}});
 assert.equal(r.statusCode,200);assert.deepEqual(r.json(),{status:'updated'});
});
test('reject identity injection and boolean coercion',async t=>{
 const app=await appFor(t,async()=>{throw Error('Unexpected query');});
 for(const payload of [{enabled:true,userId:'99'},{enabled:'false'}]){
  const r=await app.inject({method:'PATCH',url:root+'/state',headers,payload});assert.equal(r.statusCode,400);
 }
});
test('scope removal uses fixed SQL and idempotent response',async t=>{
 const app=await appFor(t,async(sql,args)=>{assert.match(sql,/mkm_notify_api_set_scope/);assert.deepEqual(args,['12','34','56','78',false]);return {rows:[{status:'unchanged'}]};});
 const r=await app.inject({method:'DELETE',url:root+'/equipments/78',headers});assert.equal(r.statusCode,200);
});
test('empty digest remains blocked',async t=>{
 const app=await appFor(t,async()=>{throw Error('Unexpected query');});
 const r=await app.inject({method:'PUT',url:root+'/preferences',headers,payload:{urgentEnabled:true,digestEnabled:true,sendEmpty:true,localTime:'18:00',timezone:'UTC'}});assert.equal(r.statusCode,400);
});
test('valid preferences preserve explicit timezone and flags',async t=>{
 const app=await appFor(t,async(sql,args)=>{assert.match(sql,/mkm_notify_api_set_preferences/);assert.deepEqual(args,['12','34','56',true,true,false,'18:00','America/Sao_Paulo']);return {rows:[{status:'updated'}]};});
 const r=await app.inject({method:'PUT',url:root+'/preferences',headers,payload:{urgentEnabled:true,digestEnabled:true,sendEmpty:false,localTime:'18:00',timezone:'America/Sao_Paulo'}});assert.equal(r.statusCode,200);
});
test('unavailable mutation is not found and auth required',async t=>{
 const app=await appFor(t,async()=>({rows:[{status:'unavailable'}]}));
 assert.equal((await app.inject({method:'DELETE',url:root,headers})).statusCode,404);
 assert.equal((await app.inject({method:'DELETE',url:root})).statusCode,401);
});
