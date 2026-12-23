'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,createHash}=require('node:crypto');
const {confirmEmailRecipient}=require('../../src/modules/notifications/email/emailRecipientProof');
function fixture({owned=true,active=true,wrong=false}={}){
 const challenge=randomBytes(32).toString('base64url'),calls=[];
 const client={async query(sql,args){
  calls.push({sql,args});
  if(sql.includes('SELECT id FROM public.users'))return {rows:active?[{id:'1'}]:[]};
  if(sql.includes('SELECT id FROM public.notification_recipients'))return {rows:owned?[{id:'2'}]:[]};
  if(sql.includes('p.challenge_hash'))return {rows:[{challenge_hash:createHash('sha256').update(wrong?'wrong':challenge).digest('hex'),unexpired:true,failed_attempts:0}]};
  return {rows:[],rowCount:1};
 }};
 return {client,challenge,calls};
}
test('Email proof binds active owner and fixed channel, leaves alerts disabled',async()=>{
 const f=fixture();
 assert.equal((await confirmEmailRecipient(f.client,{actorUserId:'1',recipientId:'2',challenge:f.challenge})).status,'verified');
 assert.ok(f.calls.some(x=>x.sql.includes("channel='email'")&&x.args[1]==='1'));
 assert.ok(f.calls.some(x=>x.sql.includes('enabled=FALSE')));
});
test('Wrong owner or inactive user cannot consume or increment proof',async()=>{
 for(const config of [{owned:false},{active:false}]){
  const f=fixture(config);
  assert.equal((await confirmEmailRecipient(f.client,{actorUserId:'1',recipientId:'2',challenge:f.challenge})).status,'not_verifiable');
  assert.ok(!f.calls.some(x=>x.sql.includes('p.challenge_hash')));
 }
});
test('Wrong valid challenge consumes a failed attempt only for owner',async()=>{
 const f=fixture({wrong:true});
 assert.equal((await confirmEmailRecipient(f.client,{actorUserId:'1',recipientId:'2',challenge:f.challenge})).status,'not_verifiable');
 assert.ok(f.calls.some(x=>x.sql.includes('failed_attempts=LEAST')));
});
