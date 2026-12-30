'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Fastify=require('fastify');
const routes=require('../../src/modules/notifications/notificationReadRoutes');
async function appFor(t,query){
 const app=Fastify();t.after(()=>app.close());
 app.decorate('authenticate',async(req,reply)=>{if(req.headers.authorization!=='Bearer fixture')return reply.code(401).send();req.user={sub:'12',sid:'34'};});
 await app.register(routes,{pool:{query}});return app;
}
test('notification API requires authentication',async t=>{
 const app=await appFor(t,async()=>{throw Error('Unexpected query');});
 assert.equal((await app.inject('/notifications/recipients')).statusCode,401);
});
test('recipient metadata uses JWT actor/session, bounded pagination and allowlist',async t=>{
 const app=await appFor(t,async(sql,args)=>{
  assert.match(sql,/mkm_notify_api_recipients/);assert.deepEqual(args,['12','34','0',2]);
  return {rows:[{id:'5',channel:'email',status:'verified',enabled:true,destination_ciphertext:'secret',challenge_hash:'secret'},{id:'6'}]};
 });
 const response=await app.inject({url:'/notifications/recipients?limit=1',headers:{authorization:'Bearer fixture'}});
 assert.equal(response.statusCode,200);assert.equal(response.headers['cache-control'],'no-store');
 assert.deepEqual(response.json(),{items:[{id:'5',channel:'email',status:'verified',enabled:true}],nextCursor:'5'});
});
test('reject oversized bigint before database access',async t=>{
 const app=await appFor(t,async()=>{throw Error('Unexpected query');});
 const res=await app.inject({url:'/notifications/recipients/9999999999999999999/preferences',headers:{authorization:'Bearer fixture'}});
 assert.equal(res.statusCode,400);
});
test('missing preference does not expose recipient existence',async t=>{
 const app=await appFor(t,async(sql,args)=>{assert.deepEqual(args,['12','34','99']);return {rows:[]};});
 assert.equal((await app.inject({url:'/notifications/recipients/99/preferences',headers:{authorization:'Bearer fixture'}})).statusCode,404);
});
test('database failures never return raw details',async t=>{
 const app=await appFor(t,async()=>{throw Error('secret query');});
 const res=await app.inject({url:'/notifications/recipients',headers:{authorization:'Bearer fixture'}});
 assert.equal(res.statusCode,503);assert.doesNotMatch(res.body,/secret query/);
});
