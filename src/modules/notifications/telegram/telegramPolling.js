'use strict';
const {confirmTelegramUpdate}=require('./telegramRecipientProof');
const {id}=require('../recipientVault');
const {parseTelegramUpdate}=require('./telegramUpdateParser');
const {setTimeout:sleep}=require('node:timers/promises');

// A dedicated pooled session holds the advisory lock for one entire poll
// cycle. No transaction is open while waiting for the Telegram HTTP reply.
// No offset is persisted across restarts: unacknowledged updates are safe
// to replay against transactional receipts, including failed proof attempts.
// Telegram can randomize update IDs after a week without messages.
function createTelegramPolling({enabled=false,pool,telegram,vault,botId,contracts=null,startReply=null}={}){
 if(enabled!==true)return Object.freeze({runOnce:async()=>({status:'disabled'})});
 id(botId,'botId');
 if(!pool||typeof pool.connect!=='function'||!telegram||
    typeof telegram.getUpdates!=='function'||typeof telegram.getMe!=='function'||
    !vault||typeof vault.open!=='function')
  throw Error('Telegram polling dependencies required');
 let running=false,offset,offsetAt=0,failures=0,blockedUntil=0;
 const key='mkm:telegram:poll:v1:'+botId;
 function defer(error){
  failures=Math.min(failures+1,10);
  const retry=error?.code==='RATE_LIMITED'&&Number.isSafeInteger(error.retryAfter)
   &&error.retryAfter>0?error.retryAfter:0;
  const delay=Math.max(Math.min(300,2**failures),retry);
  blockedUntil=Date.now()+Math.min(delay,Math.floor((Number.MAX_SAFE_INTEGER-Date.now())/1000))*1000;
  return {status:'backoff',retryAfterSeconds:delay};
 }
 async function runOnce({signal}={}){
  if(signal?.aborted)return {status:'stopped'};
  if(running)return {status:'busy'};
  if(Date.now()<blockedUntil)return {status:'backoff',
   retryAfterSeconds:Math.ceil((blockedUntil-Date.now())/1000)};
  running=true;
  let client,locked=false,inTx=false,destroy=false;
  try{
   client=await pool.connect();
   const lock=await client.query(
    'SELECT pg_try_advisory_lock(hashtextextended($1::text,0)) AS locked',[key]);
   if(lock.rows[0]?.locked!==true)return {status:'busy'};
   locked=true;
   // Validate actual bot identity before trusting updates or acknowledging IDs.
   const me=await telegram.getMe({signal});
   if(me.id!==botId)return {status:'identity_mismatch'};
   if(Date.now()-offsetAt>24*60*60*1000)offset=undefined;
   const updates=await telegram.getUpdates({offset,timeout:20,signal});
   if(!Array.isArray(updates)||updates.length>100||
      updates.some(x=>!Number.isSafeInteger(x?.update_id)||
       x.update_id<0||x.update_id>=Number.MAX_SAFE_INTEGER))
    throw Error('Invalid Telegram batch');
   let processed=0,duplicates=0,verified=0;
   for(const update of [...updates].sort((a,b)=>a.update_id-b.update_id)){
    if(signal?.aborted)return {status:'stopped',processed,duplicates,verified};
    await client.query('BEGIN');inTx=true;
    const receipt=await client.query(`
     INSERT INTO public.telegram_update_receipts(bot_id,update_id)
     VALUES($1::bigint,$2::bigint) ON CONFLICT DO NOTHING
     RETURNING update_id
    `,[botId,String(update.update_id)]);
    let result,replyChat=null;
    if(receipt.rowCount===1){
     const parsed=startReply?parseTelegramUpdate(update):null;
     if(parsed?.command==='start'){
      if(await startReply.reserve(client,parsed.chatId))replyChat=parsed.chatId;
      result={status:'ignored'};
     }else result=await confirmTelegramUpdate(client,{update,vault,contracts});
    }else if(receipt.rowCount!==0)throw Error('Invalid receipt result');
    await client.query('COMMIT');inTx=false;
    if(receipt.rowCount===1){processed++;if(result.status==='verified')verified++;}
    else duplicates++;
    // Advance only after commit; failed processing cannot acknowledge a gap.
    offset=Math.max(offset??0,update.update_id+1);offsetAt=Date.now();
    if(replyChat&&!signal?.aborted)await startReply.send(client,replyChat,signal);
   }
   failures=0;blockedUntil=0;
   return {status:'polled',processed,duplicates,verified};
  }catch(error){
   if(inTx&&client){try{await client.query('ROLLBACK');}catch{destroy=true;}}
   // Drop a potentially broken session rather than return a held lock.
   destroy=true;
   if(signal?.aborted)return {status:'stopped'};
   return defer(error);
  }finally{
   try{
    if(client){
     if(locked&&!destroy){
      try{
       const unlock=await client.query(
        'SELECT pg_advisory_unlock(hashtextextended($1::text,0)) AS unlocked',[key]);
       if(unlock.rows[0]?.unlocked!==true)destroy=true;
      }catch{destroy=true;}
     }
     client.release(destroy);
    }
   }finally{running=false;}
  }
 }
 // Explicitly invoked by a future supervisor; importing starts nothing.
 async function run({signal}={}){
  if(!signal||typeof signal.aborted!=='boolean')throw Error('AbortSignal required');
  while(!signal.aborted){
   const result=await runOnce({signal});
   if(result.status==='identity_mismatch')return result;
   if(result.status==='stopped')return result;
   const seconds=result.status==='backoff'?result.retryAfterSeconds:
    result.status==='busy'?2:1;
   try{await sleep(Math.min(seconds*1000,2147483647),undefined,{signal});}
   catch{if(signal.aborted)break;throw Error('Polling wait failed');}
  }
  return {status:'stopped'};
 }
 return Object.freeze({runOnce,run});
}
module.exports={createTelegramPolling};
