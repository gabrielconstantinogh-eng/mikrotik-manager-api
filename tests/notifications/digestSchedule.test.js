'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createDigestScheduleRepository,validatePreferences}=require('../../src/modules/notifications/digest/digestScheduleRepository');
const {createDigestScheduler}=require('../../src/modules/notifications/digest/digestScheduler');
const preferences={urgentEnabled:true,digestEnabled:true,sendEmpty:false,localTime:'18:00',timezone:'America/Sao_Paulo'};
const now='2026-12-23T21:05:00.000Z',due='2026-12-23T21:00:00.000Z',start='2026-12-22T21:00:00.000Z',next='2026-12-24T21:00:00.000Z';
function fixture({authorized=true,old=true,duplicate=false,expired=false,failAdvance=false,notDue=false,precise=false}={}){
 const calls=[];const p={urgent_enabled:true,digest_enabled:true,send_empty:false,local_time:'18:00:00',
 timezone:'America/Sao_Paulo',window_start_at:start,next_due_at:due,next_local_date:'2026-12-23',
 ...(precise?{next_due_exact:'2026-12-23 21:00:00.000123+00',window_start_exact:'2026-12-22 21:00:00.000456+00'}:{}),
 now_at:expired?'2026-12-26T00:00:00Z':notDue?'2026-12-23T20:00:00Z':now};
 const c={async query(sql,args){
  calls.push({sql,args});
  if(sql.includes('JOIN public.users')&&sql.includes('FOR UPDATE OF r'))return {rows:authorized?[{id:'2'}]:[]};
  if(sql.includes('FROM public.notification_email_preferences')&&sql.includes('FOR UPDATE'))return {rows:old?[p]:[]};
  if(sql.includes('pg_timezone_names'))return {rows:[{}]};
  if(sql.includes('SELECT statement_timestamp() AS now_at'))return {rows:[{now_at:now}]};
  if(sql.includes('mkm_next_digest_boundary'))return {rows:[{local_date:'2026-12-24',due_at:next}]};
  if(sql.includes('INSERT INTO public.notification_digest_runs'))return {rowCount:duplicate?0:1,rows:duplicate?[]:[{id:'1'}]};
  if(sql.includes('UPDATE public.notification_email_preferences')&&failAdvance)throw Error('fixture');
  return {rowCount:1,rows:[]};
 },release(){calls.push({sql:'release'});}};
 const pool={connect:async()=>c,query:async()=>({rows:[{recipient_id:'2'}]})};
 return {calls,pool};
}
test('strict preferences and disabled scheduler',async()=>{
 for(const patch of [{localTime:'24:00'},{timezone:'Mars/Olympus'},{digestEnabled:'true'}])
  assert.throws(()=>validatePreferences({...preferences,...patch}));
 assert.deepEqual(await createDigestScheduler().runOnce(),{status:'disabled'});
});
test('first opt-in anchors now, stores next boundary, never sends',async()=>{
 const f=fixture({old:false});
 const result=await createDigestScheduleRepository({pool:f.pool}).setPreferences({actorUserId:'1',recipientId:'2',...preferences});
 assert.deepEqual(result,{status:'updated',nextDueAt:next});
 const up=f.calls.find(x=>x.sql.includes('INSERT INTO public.notification_email_preferences'));
 assert.deepEqual(up.args.slice(6),[now,next,'2026-12-24']);
 assert.ok(f.calls.some(x=>x.sql==='COMMIT'));
});
test('unchanged schedule preserves cursor; opt-out clears it and cancels runs',async()=>{
 for(const digestEnabled of [true,false]){
  const f=fixture();
  await createDigestScheduleRepository({pool:f.pool}).setPreferences({actorUserId:'1',recipientId:'2',...preferences,digestEnabled});
  const up=f.calls.find(x=>x.sql.includes('INSERT INTO public.notification_email_preferences'));
  assert.deepEqual(up.args.slice(6),digestEnabled?[start,due,'2026-12-23']:[null,null,null]);
  assert.equal(f.calls.some(x=>x.sql.includes("SET status='cancelled'")),!digestEnabled);
 }
});
test('foreign or inactive owner cannot change preferences',async()=>{
 const f=fixture({authorized:false});
 assert.equal((await createDigestScheduleRepository({pool:f.pool}).setPreferences({actorUserId:'1',recipientId:'2',...preferences})).status,'not_authorized');
 assert.ok(!f.calls.some(x=>x.sql.includes('INSERT INTO public.notification_email_preferences')));
});
test('due slot and cursor commit together, no duplicate on conflict',async()=>{
 for(const duplicate of [true,false]){
  const f=fixture({duplicate});
  const result=await createDigestScheduler({pool:f.pool,enabled:true}).runOnce();
  assert.equal(result[duplicate?'duplicate':'pending'],1);
  const insert=f.calls.find(x=>x.sql.includes('INSERT INTO public.notification_digest_runs'));
  assert.deepEqual(insert.args,['2','2026-12-23','America/Sao_Paulo','18:00:00',start,due,false,'pending']);
  assert.ok(f.calls.some(x=>x.sql==='COMMIT'));
 }
});
test('restart catchup records expired slots, stale candidates not generated',async()=>{
 const f=fixture({expired:true});
 assert.equal((await createDigestScheduler({pool:f.pool,enabled:true}).runOnce()).skipped_expired,1);
 assert.equal(f.calls.find(x=>x.sql.includes('INSERT INTO public.notification_digest_runs')).args.at(-1),'skipped_expired');
 const g=fixture({notDue:true});
 assert.equal((await createDigestScheduler({pool:g.pool,enabled:true}).runOnce()).not_due,1);
 assert.ok(!g.calls.some(x=>x.sql.includes('INSERT INTO public.notification_digest_runs')));
});
test('failure advancing cursor rolls back inserted identity',async()=>{
 const f=fixture({failAdvance:true});
 await assert.rejects(createDigestScheduler({pool:f.pool,enabled:true}).runOnce(),/transaction failed/);
 assert.ok(f.calls.some(x=>x.sql==='ROLLBACK'));assert.ok(!f.calls.some(x=>x.sql==='COMMIT'));
});

test('scheduler preserves PostgreSQL microsecond cursor for insert and compare',async()=>{
 const f=fixture({precise:true});
 assert.equal((await createDigestScheduler({pool:f.pool,enabled:true}).runOnce()).pending,1);
 const insert=f.calls.find(x=>x.sql.includes('INSERT INTO public.notification_digest_runs'));
 const update=f.calls.find(x=>x.sql.includes('UPDATE public.notification_email_preferences'));
 assert.equal(insert.args[4],'2026-12-22 21:00:00.000456+00');
 assert.equal(insert.args[5],'2026-12-23 21:00:00.000123+00');
 assert.equal(update.args[1],insert.args[5]);
});
