'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createDigestMaterializer,claimNext,acknowledge,reject}=require('../../src/modules/notifications/digest/digestOutboxRepository');
const {formatDigest}=require('../../src/modules/notifications/digest/digestFormatter');
const from='2026-12-22T21:00:00Z',to='2026-12-23T21:00:00Z',token='10000000-0000-4000-8000-000000000001';
function fixture({empty=false,sendEmpty=false,expired=false,complete=true}={}){
 const calls=[];
 const c={async query(sql,args){calls.push({sql,args});
  if(sql.includes('FOR UPDATE OF r'))return {rows:[{id:'2'}]};
  if(sql.includes('FROM public.notification_email_preferences')&&sql.includes('FOR UPDATE'))return {rows:[{digest_enabled:true}]};
  if(sql.includes('SELECT id::text,window_start'))return {rows:[{id:'9',window_start:from,window_end:to,send_empty:sendEmpty,now_at:expired?'2026-12-26T00:00:00Z':to}]};
  if(sql.includes('FROM public.notification_email_digest_events'))return {rows:empty?[]:[{eventId:'25',equipmentId:'4',interfaceId:null,eventType:'equipment_unreachable',severity:'critical',startedAt:from,resolvedAt:null}]};
  return {rows:[],rowCount:1};
 },release(){}};
 const pool={connect:async()=>c,query:async()=>({rows:[{id:'9',recipient_id:'2'}]})};
 return {calls,materializer:createDigestMaterializer({pool,enabled:true,resolveScope:async()=>({historyComplete:complete,equipmentIds:['4']})})};
}
test('materializer stores authorized structured snapshot and queues one run',async()=>{
 const f=fixture();assert.deepEqual(await f.materializer.runOnce(),{status:'queued',runId:'9'});
 const q=f.calls.find(x=>x.sql.includes('SET status=$2,snapshot'));
 const snapshot=JSON.parse(q.args[2]);assert.equal(snapshot.ongoing,1);assert.equal(snapshot.groups.length,1);
 assert.match(formatDigest(snapshot).text,/Equipamento #4/);
 assert.ok(f.calls.some(x=>x.sql==='COMMIT'));
});
test('empty digest requires opt-in; expired and incomplete windows do not queue',async()=>{
 for(const [opts,status] of [[{empty:true},'skipped_empty'],[{empty:true,sendEmpty:true},'queued'],[{expired:true},'skipped_expired'],[{complete:false},'scope_unavailable']]){
  const f=fixture(opts);assert.equal((await f.materializer.runOnce()).status,status);
 }
});
test('digest lease identity, fencing and retry SQL are channel-specific',async()=>{
 const calls=[];const db={async query(sql,args){calls.push({sql,args});
  return {rowCount:1,rows:[{id:'9',recipient_id:'2',lease_token:token,status:'queued'}]};}};
 assert.deepEqual(await claimNext(db,{channel:'email'}),{id:'9',digestId:'9',channel:'email',recipientRef:'2',leaseToken:token});
 assert.match(calls[0].sql,/SKIP LOCKED/);
 assert.equal(await acknowledge(db,{id:'9',token}),true);assert.match(calls[1].sql,/lease_token=\$2::uuid/);
 assert.equal((await reject(db,{id:'9',token,errorCode:'RATE_LIMITED',retryAfterSeconds:120})).status,'queued');
 assert.equal(calls[2].args[3],120);
 await assert.rejects(claimNext(db,{channel:'telegram'}));
});
