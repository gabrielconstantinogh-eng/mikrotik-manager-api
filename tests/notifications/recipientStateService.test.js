'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {changeRecipientState}=
 require('../../src/modules/notifications/recipientStateService');
function db({found=true}={}){
 const calls=[];
 const client={query:async(sql,args)=>{
  calls.push({sql,args});
  if(sql.startsWith('SAVEPOINT')||sql.startsWith('RELEASE SAVEPOINT'))
   return {rowCount:0,rows:[]};
  if(sql.includes('UPDATE public.notification_recipients'))
   return {rowCount:found?1:0,rows:found?[{id:'7'}]:[]};
  if(sql.includes('UPDATE public.notification_outbox'))
   return {rowCount:2,rows:[]};
  if(sql.includes('DELETE FROM public.notification_recipient_proofs'))
   return {rowCount:1,rows:[]};
  if(sql.includes('INSERT INTO public.audit_logs'))
   return {rowCount:1,rows:[]};
  throw Error('Unexpected SQL');
 }};
 return {client,calls};
}
test('disabling blocks queued and leased jobs and writes audit without PII',async()=>{
 const h=db();
 assert.deepEqual(await changeRecipientState(h.client,{
  actorUserId:'1',recipientId:'7',operation:'disable'
 }),{status:'updated'});
 assert.equal(h.calls.length,5);
 assert.match(h.calls[2].sql,/r.user_id=\$2::bigint/);
 assert.match(h.calls[2].sql,/u.is_active=TRUE/);
 assert.match(h.calls[3].sql,/status='cancelled'/);
 assert.match(h.calls[3].sql,/lease_token=NULL/);
 assert.match(h.calls[3].sql,/status IN \('queued','leased'\)/);
 assert.equal(h.calls[4].args[1],'notifications.recipient.disable');
});
test('revoke also invalidates pending proof and never deletes delivery history',async()=>{
 const h=db();
 assert.deepEqual(await changeRecipientState(h.client,{
  actorUserId:'1',recipientId:'7',operation:'revoke'
 }),{status:'revoked'});
 assert.equal(h.calls.length,6);
 assert.match(h.calls[4].sql,/DELETE FROM public.notification_recipient_proofs/);
 assert.equal(h.calls[5].args[1],'notifications.recipient.revoke');
 assert.doesNotMatch(h.calls[3].sql,/DELETE FROM/);
});
test('enabling requires verified recipient, no cancelled jobs are revived',async()=>{
 const h=db();
 assert.equal((await changeRecipientState(h.client,{
  actorUserId:'1',recipientId:'7',operation:'enable'
 })).status,'updated');
 assert.equal(h.calls.length,4);
 assert.match(h.calls[2].sql,/ELSE 'verified'/);
 assert.equal(h.calls.some(c=>c.sql.includes('UPDATE public.notification_outbox')),false);
});
test('wrong user or revoked recipient cannot mutate or audit',async()=>{
 const h=db({found:false});
 assert.deepEqual(await changeRecipientState(h.client,{
  actorUserId:'1',recipientId:'7',operation:'revoke'
 }),{status:'not_authorized_or_unavailable'});
 assert.equal(h.calls.length,3);
});
test('invalid actors, operations and IDs fail before accessing SQL',async()=>{
 const fail={query:async()=>{throw Error('DB accessed');}};
 for(const options of [
  {actorUserId:'01',recipientId:'7',operation:'enable'},
  {actorUserId:'1',recipientId:'0',operation:'enable'},
  {actorUserId:'1',recipientId:'7',operation:'delete'},
  {actorUserId:null,recipientId:'7',operation:'revoke'}
 ]) await assert.rejects(changeRecipientState(fail,options),/Invalid/);
});
test('state change requires transaction, not a standalone database query',async()=>{
 const client={query:async sql=>{if(sql.startsWith('SAVEPOINT'))
  throw Error('SAVEPOINT outside transaction');throw Error('Unexpected access');
 }};
 await assert.rejects(changeRecipientState(client,{
  actorUserId:'1',recipientId:'7',operation:'disable'
 }),/SAVEPOINT/);
});
