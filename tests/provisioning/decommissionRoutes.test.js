const {test}=require('node:test');const assert=require('node:assert/strict');const Fastify=require('fastify');const rateLimit=require('@fastify/rate-limit');const routes=require('../../src/modules/provisioning/decommissionRoutes');
test('decommission HTTP submits only authorized explicit confirmation; no arbitrary target; cleanup gated',async t=>{
 const calls=[];const app=Fastify();t.after(()=>app.close());await app.register(rateLimit,{global:false});
 app.decorate('authenticate',async(req,reply)=>{if(!req.headers.authorization)return reply.code(401).send({error:'unauthorized'});req.user={sub:req.headers.authorization.slice(7)};});
 await app.register(routes,{operatorIds:'1',pool:{query:async(sql,args)=>{calls.push({sql,args});return sql.includes('_enqueue')?{rows:[{status:'pending'}]}:{rows:[{target:null}]};}}});
 const ask=(user,payload)=>app.inject({method:'POST',url:'/provisioning/decommission/2',headers:user?{authorization:'Bearer '+user}:{},payload});
 assert.equal((await ask(null,{mode:'purge',confirmation:'EXCLUIR 2'})).statusCode,401);
 assert.equal((await ask('9',{mode:'purge',confirmation:'EXCLUIR 2'})).statusCode,403);
 assert.equal((await ask('1',{mode:'purge',confirmation:'EXCLUIR 1'})).statusCode,400);
 const good=await ask('1',{mode:'purge',confirmation:'EXCLUIR 2'});assert.equal(good.statusCode,202);assert.deepEqual(good.json(),{id:'2',status:'pending'});assert.deepEqual(calls[0].args,['2','1','purge','EXCLUIR 2']);assert.equal(calls.length,1);
 assert.equal((await app.inject({method:'GET',url:'/provisioning/decommission/2/cleanup',headers:{authorization:'Bearer 1'}})).statusCode,409);
});
