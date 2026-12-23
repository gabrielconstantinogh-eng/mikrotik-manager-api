'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createTelegramPolling}=require('../../src/modules/notifications/telegram/telegramPolling');
function fixture({batches=[[{update_id:10}]],lock=true,failCommit=false,wrongBot=false,error=null}={}){
 const receipts=new Set(),calls=[],offsets=[];
 let pending=null,idx=0;
 const client={async query(sql,args){
  calls.push(sql);
  if(sql.includes('pg_try_advisory_lock'))return {rows:[{locked:lock}]};
  if(sql.includes('pg_advisory_unlock'))return {rows:[{unlocked:true}]};
  if(sql==='BEGIN'){pending=null;return {};}
  if(sql.includes('INSERT INTO public.telegram_update_receipts')){
   if(receipts.has(args[1]))return {rowCount:0};
   pending=args[1];return {rowCount:1};
  }
  if(sql==='COMMIT'){
   if(failCommit)throw Error('commit failed');
   if(pending!==null)receipts.add(pending);
   pending=null;
  }
  if(sql==='ROLLBACK')pending=null;
  return {};
 },release(destroy){calls.push(destroy?'destroy':'release');}};
 const deps={enabled:true,botId:'123',pool:{connect:async()=>client},
  vault:{open(){}},telegram:{getMe:async()=>({id:wrongBot?'999':'123'}),
   async getUpdates({offset}){offsets.push(offset);if(error)throw error;
    return batches[idx++]??[];}}};
 return {deps,calls,receipts,offsets,poller:createTelegramPolling(deps)};
}
test('Polling is disabled by default',async()=>{
 assert.deepEqual(await createTelegramPolling().runOnce(),{status:'disabled'});
});
test('Polling records even ignored messages and advances after commit',async()=>{
 const f=fixture({batches:[[{update_id:12},{update_id:10}],[]]});
 assert.deepEqual(await f.poller.runOnce(),{status:'polled',processed:2,duplicates:0,verified:0});
 await f.poller.runOnce();
 assert.deepEqual(f.offsets,[undefined,13]);
 assert.deepEqual([...f.receipts],['10','12']);
 assert.equal(f.calls.at(-1),'release');
});
test('Restarted poller deduplicates persisted update receipts',async()=>{
 const f=fixture({batches:[[{update_id:10}],[{update_id:10}]]});
 await f.poller.runOnce();
 const restarted=createTelegramPolling(f.deps);
 assert.deepEqual(await restarted.runOnce(),{status:'polled',processed:0,duplicates:1,verified:0});
 assert.deepEqual(f.offsets,[undefined,undefined]);
});
test('Unavailable advisory lock prevents provider requests',async()=>{
 const f=fixture({lock:false});
 assert.equal((await f.poller.runOnce()).status,'busy');
 assert.equal(f.offsets.length,0);
});
test('Bot identity mismatch prevents polling',async()=>{
 const f=fixture({wrongBot:true});
 assert.equal((await f.poller.runOnce()).status,'identity_mismatch');
 assert.equal(f.offsets.length,0);
});
test('Commit failure rolls back receipt and destroys session',async()=>{
 const f=fixture({failCommit:true});
 assert.equal((await f.poller.runOnce()).status,'backoff');
 assert.equal(f.receipts.size,0);
 assert.ok(f.calls.includes('ROLLBACK'));
 assert.equal(f.calls.at(-1),'destroy');
});
test('Provider rate limit prevents early polling retry',async()=>{
 const f=fixture({error:{code:'RATE_LIMITED',retryAfter:120}});
 assert.deepEqual(await f.poller.runOnce(),{status:'backoff',retryAfterSeconds:120});
 assert.equal((await f.poller.runOnce()).status,'backoff');
 assert.equal(f.offsets.length,1);
});
test('Malformed update batch is not acknowledged or inserted',async()=>{
 const f=fixture({batches:[[{update_id:10},{update_id:-1}]]});
 assert.equal((await f.poller.runOnce()).status,'backoff');
 assert.equal(f.receipts.size,0);
});
test('Already aborted signal avoids all dependencies',async()=>{
 const f=fixture();
 assert.equal((await f.poller.runOnce({signal:AbortSignal.abort()})).status,'stopped');
 assert.equal(f.calls.length,0);
});
