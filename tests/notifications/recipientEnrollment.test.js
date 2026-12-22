'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createRecipientVault}=require('../../src/modules/notifications/recipientVault');
const {prepareRecipientEnrollment,listRecipientMetadata}=
 require('../../src/modules/notifications/recipientEnrollment');
const vault=createRecipientVault({
 encryptionKey:Buffer.alloc(32,0x31),lookupKey:Buffer.alloc(32,0x32)
});
function mock({active=true,existing=false}={}){
 const calls=[];
 const client={query:async(sql,args)=>{
  calls.push({sql,args});
  if(sql.startsWith('SAVEPOINT')||sql.startsWith('RELEASE SAVEPOINT'))
   return {rows:[]};
  if(sql.includes('FROM public.users')&&sql.includes('FOR UPDATE'))
   return {rows:active?[{id:'1'}]:[]};
  if(sql.includes('INSERT INTO public.notification_recipients'))
   return {rows:existing?[]:[{id:'7'}]};
  if(sql.includes('INSERT INTO public.notification_recipient_proofs'))
   return {rowCount:1,rows:[]};
  if(sql.includes('SELECT r.id::text'))
   return {rows:[{id:'7',channel:'email',status:'pending',enabled:false,
    created_at:new Date('2026-12-22T00:00:00Z'),verified_at:null,
    revoked_at:null,destination_ciphertext:'DO_NOT_SHOW'}]};
  throw Error('Unexpected query');
 }};
 return {client,calls};
}
test('pending enrollment stores ciphertext and only a hashed one-time challenge',async()=>{
 const h=mock();
 const result=await prepareRecipientEnrollment(h.client,{
  userId:'1',channel:'email',destination:'alice@example.com',vault
 });
 assert.equal(result.status,'pending');
 assert.equal(result.recipientId,'7');
 assert.match(result.outOfBandChallenge,/^[A-Za-z0-9_-]{43}$/);
 assert.equal(h.calls.length,5);
 assert.match(h.calls[0].sql,/SAVEPOINT/);
 assert.match(h.calls[2].sql,/FOR UPDATE/);
 assert.match(h.calls[3].sql,/ON CONFLICT/);
 assert.match(h.calls[4].sql,/10 minutes/);
 assert.equal(h.calls[3].args[3] instanceof Buffer,true);
 assert.equal(h.calls[3].args[4].length,12);
 assert.equal(h.calls[3].args[5].length,16);
 assert.match(h.calls[4].args[1],/^[a-f0-9]{64}$/);
 assert.equal(h.calls[4].args[1].includes(result.outOfBandChallenge),false);
 assert.equal(JSON.stringify(h.calls).includes('alice@example.com'),false);
});
test('inactive user does not get a recipient or challenge',async()=>{
 const h=mock({active:false});
 assert.deepEqual(await prepareRecipientEnrollment(h.client,{
  userId:'1',channel:'email',destination:'a@example.com',vault
 }),{status:'not_authorized'});
 assert.equal(h.calls.length,3);
});
test('duplicate registration does not rotate an existing recipient or proof',async()=>{
 const h=mock({existing:true});
 assert.deepEqual(await prepareRecipientEnrollment(h.client,{
  userId:'1',channel:'email',destination:'a@example.com',vault
 }),{status:'already_registered'});
 assert.equal(h.calls.length,4);
});
test('enrollment rejects a caller with no established transaction',async()=>{
 const client={query:async(sql)=>{if(sql.startsWith('SAVEPOINT'))
  throw Error('SAVEPOINT outside transaction');throw Error('Unexpected DB query');
 }};
 await assert.rejects(prepareRecipientEnrollment(client,{
  userId:'1',channel:'email',destination:'a@example.com',vault
 }),/SAVEPOINT/);
});
test('invalid identity and missing vault cannot query the database',async()=>{
 const fail={query:async()=>{throw Error('Database was called');}};
 for(const args of [
  {userId:'01',channel:'email',destination:'x@example.com',vault},
  {userId:'1',channel:'webhook',destination:'x@example.com',vault},
  {userId:'1',channel:'email',destination:'x@example.com'}
 ]){
  await assert.rejects(prepareRecipientEnrollment(fail,args),/Invalid|configured/);
 }
});
test('metadata projection never reads or returns destinations, hashes or proof',async()=>{
 const h=mock();
 const rows=await listRecipientMetadata(h.client,{userId:'1'});
 assert.equal(rows.length,1);assert.equal(rows[0].status,'pending');
 assert.equal(rows[0].id,'7');
 assert.equal(Object.isFrozen(rows[0]),true);
 assert.equal(JSON.stringify(rows).includes('DO_NOT_SHOW'),false);
 assert.doesNotMatch(h.calls[0].sql,/destination|challenge_hash|ciphertext/i);
});
