'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createTransitionPublisher}=require('../../src/modules/notifications/runtime/transitionPublisher');
function fixture({stale=false,fail=false,allowed=true,recipients=[{id:'1',channel:'telegram'},{id:'2',channel:'email'}]}={}){
 const calls=[],sent=[];
 const c={async query(sql,args){calls.push({sql,args});
  if(sql.includes('pg_try_advisory'))return {rows:[{locked:true}]};
  if(sql.includes('FROM public.notification_transition_inbox'))return {rows:[{id:'3',event_id:'4',equipment_id:'5',event_action:'opened',stale,path_verified:true}]};
  return {rowCount:1,rows:[]};
 },release(){}};
 const publisher=createTransitionPublisher({pool:{connect:async()=>c},
 scope:{listRecipients:async()=>recipients,authorizeEquipment:async()=>allowed},
 telegramPublish:async(_c,a)=>sent.push(a),emailFactory:()=>async(_c,a)=>{if(fail)throw Error('fixture');sent.push(a);}});
 return {publisher,calls,sent};
}
test('fanout and inbox acknowledgment share one transaction',async()=>{
 const f=fixture();assert.equal((await f.publisher.runOnce()).status,'completed');
 assert.equal(f.sent.length,2);assert.equal(f.sent[0].channel,'telegram');assert.equal(f.sent[1].recipientId,'2');
 assert.equal(f.calls.at(-1).sql,'COMMIT');
});
test('publisher failure rolls back rather than acknowledging partial fanout',async()=>{
 const f=fixture({fail:true});await assert.rejects(f.publisher.runOnce());
 assert.equal(f.calls.at(-1).sql,'ROLLBACK');
 assert.ok(!f.calls.some(x=>x.sql.includes('SET status=')));
});
test('expired transition never resolves recipients or sends',async()=>{
 const f=fixture({stale:true});assert.equal((await f.publisher.runOnce()).status,'expired');assert.equal(f.sent.length,0);
});
test('scope denial never publishes',async()=>{
 const f=fixture({allowed:false});await f.publisher.runOnce();assert.equal(f.sent.length,0);
});
test('unbounded or duplicate fanout fails closed',async()=>{
 for(const recipients of [Array.from({length:101},(_,i)=>({id:String(i+1),channel:'email'})),[{id:'1',channel:'email'},{id:'1',channel:'email'}]]){
  const f=fixture({recipients});await assert.rejects(f.publisher.runOnce());assert.equal(f.calls.at(-1).sql,'ROLLBACK');
 }
});
