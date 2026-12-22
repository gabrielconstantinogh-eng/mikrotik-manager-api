'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {authorizedRecipient,enqueueForVerifiedRecipient}=
 require('../../src/modules/notifications/recipientAuthorization');
const NOW=Date.parse('2026-12-22T19:10:40.826Z');
const input={eventId:'41',eventAction:'opened',channel:'email',recipientRef:'7',
 nowMs:NOW,pathVerified:false,routeScopeVerified:false};
function mock({enabled=true,source=true}={}){
 const calls=[];
 const client={query:async(sql,args)=>{
  calls.push({sql,args});
  if(sql.startsWith('SAVEPOINT')||sql.startsWith('RELEASE SAVEPOINT'))
   return {rows:[]};
  if(sql.includes('FROM public.notification_recipients r')&&sql.includes('FOR SHARE'))
   return {rows:enabled?[{id:'7'}]:[]};
  if(sql.includes('FROM public.monitoring_events e')&&sql.includes('FOR SHARE'))
   return {rows:source?[{id:'41',equipment_id:'4',
    event_type:'equipment_unreachable',severity:'critical',
    started_at:new Date(NOW-5000),resolved_at:null,
    management_status:'offline',last_check_at:new Date(NOW)}]:[]};
  if(sql.includes('pg_advisory_xact_lock'))return {rows:[{}]};
  if(sql.includes('FROM public.notification_outbox o'))
   return {rows:[]};
  if(sql.includes('INSERT INTO public.notification_outbox'))
   return {rows:[{id:'99'}]};
  throw Error('Unexpected query');
 }};
 return {client,calls};
}
test('recipient authorization requires persisted verified, enabled user binding',async()=>{
 const h=mock();
 assert.equal(await authorizedRecipient(h.client,{recipientRef:'7',channel:'email'}),true);
 assert.match(h.calls[0].sql,/r.status='verified'/);
 assert.match(h.calls[0].sql,/r.enabled=TRUE/);
 assert.match(h.calls[0].sql,/u.is_active=TRUE/);
 assert.match(h.calls[0].sql,/FOR SHARE OF r,u/);
});
test('unverified or disabled recipient is suppressed before event lookup',async()=>{
 const h=mock({enabled:false});
 const result=await enqueueForVerifiedRecipient(h.client,{
  ...input,recipientVerified:true,alertsEnabled:true
 });
 assert.deepEqual(result,{status:'suppressed',reason:'recipient_not_verified_or_disabled'});
 assert.equal(h.calls.length,3);
});
test('trusted wrapper discards caller-supplied verification flags',async()=>{
 const h=mock();
 const result=await enqueueForVerifiedRecipient(h.client,{
  ...input,recipientVerified:false,alertsEnabled:false
 });
 assert.deepEqual(result,{status:'enqueued',id:'99'});
 assert.equal(h.calls.some(c=>c.sql.includes('INSERT INTO public.notification_outbox')),true);
});
test('trusted wrapper still suppresses nonexistent event',async()=>{
 const h=mock({source:false});
 const result=await enqueueForVerifiedRecipient(h.client,input);
 assert.equal(result.reason,'event_not_eligible');
 assert.equal(h.calls.some(c=>c.sql.includes('INSERT INTO public.notification_outbox')),false);
});
test('malformed recipients are refused before query and cannot get worker channel',async()=>{
 const fail={query:async()=>{throw Error('Accessed DB');}};
 for(const recipientRef of ['-1','01','1@example.org',null]){
  await assert.rejects(authorizedRecipient(fail,{recipientRef,channel:'email'}),/Invalid/);
 }
 await assert.rejects(authorizedRecipient(fail,{recipientRef:'7',channel:'webhook'}),/Invalid/);
});
