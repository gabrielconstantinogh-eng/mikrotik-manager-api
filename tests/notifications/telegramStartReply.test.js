'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createTelegramStartReply}=require('../../src/modules/notifications/telegram/telegramStartReply');
const {createRecipientVault}=require('../../src/modules/notifications/recipientVault');
const {createTelegramPolling}=require('../../src/modules/notifications/telegram/telegramPolling');
const vault=createRecipientVault({encryptionKey:Buffer.alloc(32,1),lookupKey:Buffer.alloc(32,2)});
test('start budget uses HMAC, reply only private chat, rate limit pauses',async()=>{
 const calls=[],chatId='123456789',client={query:async(sql,args)=>{calls.push([sql,args]);return {rows:[{allowed:true}]}}};
 const reply=createTelegramStartReply({vault,telegram:{sendMessage:async args=>{assert.equal(args.chatId,chatId);assert.ok(args.text.includes(chatId));throw {code:'RATE_LIMITED',retryAfter:42}}}});
 assert.equal(await reply.reserve(client,chatId),true);assert.match(calls[0][1][0],/^[a-f0-9]{64}$/);assert.ok(!JSON.stringify(calls).includes(chatId));
 await reply.send(client,chatId);assert.deepEqual(calls[1][1],[42]);
});
test('start response after commit, duplicate and forwarded updates cannot send',async()=>{
 const calls=[],seen=new Set();let pending;
 const client={query:async(sql,args)=>{
  if(sql.includes('pg_try_advisory_lock'))return {rows:[{locked:true}]};
  if(sql.includes('pg_advisory_unlock'))return {rows:[{unlocked:true}]};
  if(sql.includes('INSERT INTO public.telegram_update_receipts')){pending=args[1];return {rowCount:seen.has(pending)?0:1}}
  if(sql==='COMMIT'){seen.add(pending);calls.push('commit')}
  return {};
 },release(){}};
 const msg={chat:{id:123,type:'private'},from:{id:123,is_bot:false},text:'/start'};
 const deps={enabled:true,pool:{connect:async()=>client},vault,botId:'12345',telegram:{getMe:async()=>({id:'12345'}),getUpdates:async()=>[{update_id:1,message:msg},{update_id:2,message:{...msg,forward_origin:{type:'user'}}}]},startReply:{reserve:async()=>{calls.push('reserve');return true},send:async()=>calls.push('send')}};
 await createTelegramPolling(deps).runOnce();
 assert.deepEqual(calls,['reserve','commit','send','commit']);
 await createTelegramPolling(deps).runOnce();
 assert.equal(calls.filter(x=>x==='send').length,1);
});
