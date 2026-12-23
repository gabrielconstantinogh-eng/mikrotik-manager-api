'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash,randomBytes}=require('node:crypto');
const {createRecipientVault}=require('../../src/modules/notifications/recipientVault');
const {confirmTelegramUpdate}=require('../../src/modules/notifications/telegram/telegramRecipientProof');
const challenge=randomBytes(32).toString('base64url');
const vault=createRecipientVault({encryptionKey:randomBytes(32),lookupKey:randomBytes(32)});
const sealed=vault.seal({userId:'9',channel:'telegram',destination:'12345'});
function update(chat=12345,token=challenge){
 return {update_id:1,message:{chat:{id:chat,type:'private'},
  from:{id:chat,is_bot:false},text:'/confirm 15 '+token}};
}
function db({pending=true,wrong=false,expired=false}={}){
 const calls=[];
 return {calls,async query(sql,args){
  calls.push({sql,args});
  if(sql.includes('destination_ciphertext'))return {rows:pending?[{
   user_id:'9',destination_ciphertext:sealed.destinationCiphertext,
   destination_nonce:sealed.destinationNonce,destination_tag:sealed.destinationTag
  }]:[]};
  if(sql.includes('p.challenge_hash'))return {rows:[{
   challenge_hash:createHash('sha256').update(wrong?'other':challenge).digest('hex'),
   failed_attempts:0,unexpired:!expired
  }]};
  return {rowCount:1,rows:[{id:'15'}]};
 }};
}
test('Telegram proof binds chat before consuming challenge',async()=>{
 const client=db();
 assert.deepEqual(await confirmTelegramUpdate(client,{update:update(),vault}),
  {status:'verified',recipientId:'15'});
 assert.ok(client.calls.some(x=>x.sql.includes('enabled=FALSE')));
 assert.ok(client.calls.some(x=>x.sql.includes('audit_logs')));
});
test('Wrong chat cannot consume or decrement proof',async()=>{
 const client=db();
 assert.deepEqual(await confirmTelegramUpdate(client,{update:update(999),vault}),
  {status:'not_verifiable'});
 assert.equal(client.calls.length,3);
});
test('Already verified or revoked recipient is not confirmed again',async()=>{
 const client=db({pending:false});
 assert.equal((await confirmTelegramUpdate(client,{update:update(),vault})).status,'not_verifiable');
 assert.equal(client.calls.length,3);
});
test('Expired proof cannot be consumed',async()=>{
 const client=db({expired:true});
 assert.equal((await confirmTelegramUpdate(client,{update:update(),vault})).status,'not_verifiable');
 assert.ok(!client.calls.some(x=>x.sql.includes('UPDATE public.notification')));
});
test('Wrong challenge in bound chat increments attempts',async()=>{
 const client=db({wrong:true});
 assert.equal((await confirmTelegramUpdate(client,{update:update(),vault})).status,'not_verifiable');
 assert.ok(client.calls.some(x=>x.sql.includes('failed_attempts=LEAST')));
});
test('Malformed noncanonical challenge never touches database',async()=>{
 const client=db();
 assert.equal((await confirmTelegramUpdate(client,{update:update(12345,'A'.repeat(42)+'B'),vault})).status,'not_verifiable');
 assert.equal(client.calls.length,0);
});
test('Group commands ignored before database access',async()=>{
 const client=db(),message=update();
 message.message.chat.type='group';
 assert.equal((await confirmTelegramUpdate(client,{update:message,vault})).status,'ignored');
 assert.equal(client.calls.length,0);
});
test('Vault authentication failure is sanitized and cannot consume proof',async()=>{
 const client=db();
 await assert.rejects(confirmTelegramUpdate(client,{update:update(),
  vault:{open(){throw Error(challenge);}}}),
  e=>e.message==='Telegram recipient cannot be authenticated'&&!e.cause);
 assert.equal(client.calls.length,3);
});
