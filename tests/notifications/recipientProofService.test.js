'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {confirmRecipientChallenge,challengeDigest}=
 require('../../src/modules/notifications/recipientProofService');
const challenge=randomBytes(32).toString('base64url');
const hash=challengeDigest(challenge).toString('hex');
function harness({present=true,unexpired=true,attempts=0,storedHash=hash,
 consumed=true,verified=true}={}){
 const calls=[];
 const client={query:async(sql,args)=>{
  calls.push({sql,args});
  if(sql.startsWith('SAVEPOINT')||sql.startsWith('RELEASE SAVEPOINT'))
   return {rowCount:0,rows:[]};
  if(sql.includes('FROM public.notification_recipients r')&&sql.includes('FOR UPDATE'))
   return {rows:present?[{id:'7',user_id:'1',challenge_hash:storedHash,
    failed_attempts:attempts,unexpired}]:[]};
  if(sql.includes('UPDATE public.notification_recipient_proofs')&&
     sql.includes('failed_attempts=LEAST'))return {rowCount:1,rows:[]};
  if(sql.includes('UPDATE public.notification_recipient_proofs')&&
     sql.includes('consumed_at=statement_timestamp()'))
   return {rowCount:consumed?1:0,rows:consumed?[{recipient_id:'7'}]:[]};
  if(sql.includes('UPDATE public.notification_recipients'))
   return {rowCount:verified?1:0,rows:verified?[{id:'7'}]:[]};
  if(sql.includes('INSERT INTO public.audit_logs'))
   return {rowCount:1,rows:[]};
  throw Error('Unexpected SQL');
 }};
 return {client,calls};
}
test('valid challenge confirms once with row lock and without auto-enabling channel',async()=>{
 const h=harness();
 const result=await confirmRecipientChallenge(h.client,{
  recipientId:'7',channel:'email',challenge
 });
 assert.deepEqual(result,{status:'verified',recipientId:'7'});
 assert.equal(h.calls.length,6);
 assert.match(h.calls[2].sql,/FOR UPDATE OF r,p/);
 assert.match(h.calls[3].sql,/expires_at>statement_timestamp\(\)/);
 assert.match(h.calls[4].sql,/enabled=FALSE/);
 assert.match(h.calls[5].sql,/notifications.recipient.verified/);
 assert.equal(JSON.stringify(h.calls).includes(challenge),false);
});
test('wrong challenge consumes one bounded attempt, not the proof',async()=>{
 const h=harness();
 const result=await confirmRecipientChallenge(h.client,{
  recipientId:'7',channel:'telegram',
  challenge:randomBytes(32).toString('base64url')
 });
 assert.equal(result.status,'not_verifiable');
 assert.equal(h.calls.length,4);
 assert.match(h.calls[3].sql,/LEAST\(5,failed_attempts\+1\)/);
});
test('replay, expiry and exhausted challenge never change recipient',async()=>{
 for(const opts of [{present:false},{unexpired:false},{attempts:5}]){
  const h=harness(opts);
  assert.equal((await confirmRecipientChallenge(h.client,{
   recipientId:'7',channel:'email',challenge
  })).status,'not_verifiable');
  assert.equal(h.calls.length,3);
 }
});
test('expired during transaction cannot verify or audit',async()=>{
 const h=harness({consumed:false});
 assert.equal((await confirmRecipientChallenge(h.client,{
  recipientId:'7',channel:'email',challenge
 })).status,'not_verifiable');
 assert.equal(h.calls.length,4);
});
test('conflicting recipient transition aborts enclosing transaction',async()=>{
 const h=harness({verified:false});
 await assert.rejects(confirmRecipientChallenge(h.client,{
  recipientId:'7',channel:'email',challenge
 }),/transaction conflict/);
 assert.equal(h.calls.length,5);
});
test('noncanonical, shortened or secret-shaped challenge rejected before any query',async()=>{
 const fail={query:async()=>{throw Error('Database touched');}};
 for(const value of ['short','',null,undefined,'a'.repeat(43),'a:bot-token',' \n'+challenge]){
  await assert.rejects(confirmRecipientChallenge(fail,{
   recipientId:'7',channel:'email',challenge:value
  }),/Invalid confirmation challenge/);
 }
});
test('missing transaction cannot consume proof',async()=>{
 const client={query:async sql=>{if(sql.startsWith('SAVEPOINT'))
  throw Error('SAVEPOINT outside transaction');throw Error('Unexpected DB access');
 }};
 await assert.rejects(confirmRecipientChallenge(client,{
  recipientId:'7',channel:'email',challenge
 }),/SAVEPOINT/);
});
