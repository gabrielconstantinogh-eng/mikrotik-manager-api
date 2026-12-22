'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {enqueueEligibleNotification}=
 require('../../src/modules/notifications/notificationEnqueueService');
const NOW=Date.parse('2026-12-22T19:10:40.826Z');
const args={eventId:'41',eventAction:'opened',channel:'telegram',recipientRef:'9',
 recipientVerified:true,alertsEnabled:true,nowMs:NOW};
const event={id:'41',equipment_id:'4',event_type:'equipment_unreachable',
 severity:'critical',started_at:new Date(NOW-60000),resolved_at:null,
 management_status:'offline',last_check_at:new Date(NOW)};
function harness(row=event,previous=null,inserted='900'){
 const calls=[];
 const client={query:async(sql,bind)=>{
  calls.push({sql,bind});
  if(sql.startsWith('SAVEPOINT')||sql.startsWith('RELEASE SAVEPOINT'))return {rows:[]};
  if(sql.includes('FROM public.monitoring_events e')&&sql.includes('FOR SHARE'))
   return {rows:row?[row]:[]};
  if(sql.includes('pg_advisory_xact_lock'))return {rows:[{}]};
  if(sql.includes('FROM public.notification_outbox o'))
   return {rows:previous?[previous]:[]};
  if(sql.includes('INSERT INTO public.notification_outbox'))
   return {rows:inserted?[{id:inserted}]:[]};
  throw Error('Unexpected SQL');
 }};
 return {client,calls};
}
test('creates one eligible intent using a transactional advisory cooldown lock',async()=>{
 const h=harness();
 assert.deepEqual(await enqueueEligibleNotification(h.client,args),
  {status:'enqueued',id:'900'});
 assert.equal(h.calls.length,6);
 assert.match(h.calls[3].sql,/pg_advisory_xact_lock/);
 assert.match(h.calls[4].sql,/recipient_ref=\$4/);
 assert.match(h.calls[5].sql,/ON CONFLICT DO NOTHING/);
 assert.equal(h.calls[5].bind[3],'9');
});
test('no recipient authorization means no database interaction',async()=>{
 const h=harness();
 assert.equal((await enqueueEligibleNotification(h.client,{
  ...args,recipientVerified:false})).reason,'delivery_not_authorized');
 assert.equal(h.calls.length,0);
});
test('missing or disabled source event produces no notification',async()=>{
 const h=harness(null);
 assert.equal((await enqueueEligibleNotification(h.client,args)).reason,'event_not_eligible');
 assert.equal(h.calls.length,3);
});
test('repeated event within cooldown is not inserted',async()=>{
 const h=harness(event,{createdAt:new Date(NOW-500),severity:'critical'});
 assert.deepEqual(await enqueueEligibleNotification(h.client,args),
  {status:'suppressed',reason:'cooldown'});
 assert.equal(h.calls.length,5);
});
test('restored event can be queued despite cooldown for its opening',async()=>{
 const row={...event,resolved_at:new Date(NOW-100)};
 const h=harness(row,{createdAt:new Date(NOW-500),severity:'critical'});
 assert.equal((await enqueueEligibleNotification(h.client,{
  ...args,eventAction:'resolved'})).status,'enqueued');
});
test('WAN without verified evidence never enqueues, even if REST online',async()=>{
 const row={...event,event_type:'wan_failover',resolved_at:new Date(NOW),
  management_status:'online'};
 const h=harness(row);
 const res=await enqueueEligibleNotification(h.client,{
  ...args,eventAction:'occurred',pathVerified:false,routeScopeVerified:true
 });
 assert.equal(res.reason,'wan_evidence_unverified');
 assert.equal(h.calls.length,5);
});
test('unreachable manager suppresses link cascade but preserves source event',async()=>{
 const h=harness({...event,event_type:'link_interface_down'});
 const res=await enqueueEligibleNotification(h.client,args);
 assert.equal(res.reason,'management_unavailable');
 assert.equal(h.calls.length,5);
});
test('stale management online is unknown, not a healthy WAN',async()=>{
 const h=harness({...event,event_type:'link_interface_down',
  management_status:'online',last_check_at:new Date(NOW-61000)});
 assert.equal((await enqueueEligibleNotification(h.client,args)).reason,'management_unavailable');
});
test('invalid action for current event state is not enqueued',async()=>{
 const h=harness({...event,resolved_at:new Date(NOW)});
 assert.equal((await enqueueEligibleNotification(h.client,args)).reason,
  'event_transition_not_current');
 assert.equal(h.calls.length,3);
});
test('duplicate event identity is harmless and returned separately',async()=>{
 const h=harness(event,null,null);
 assert.deepEqual(await enqueueEligibleNotification(h.client,args),{status:'duplicate'});
});

test('requires a preexisting PostgreSQL transaction (SAVEPOINT guard)',async()=>{
 const client={query:async(sql)=>{if(sql.startsWith('SAVEPOINT'))
  throw Error('SAVEPOINT can only be used in transaction blocks');
  throw Error('Never query data outside a transaction');
 }};
 await assert.rejects(enqueueEligibleNotification(client,args),/SAVEPOINT/);
});
test('stale or future opening cannot be enqueued retroactively',async()=>{
 for(const started_at of [new Date(NOW-301000),new Date(NOW+1000)]){
  const h=harness({...event,started_at});
  assert.equal((await enqueueEligibleNotification(h.client,args)).reason,'event_stale_or_future');
  assert.equal(h.calls.length,3);
 }
});
test('recovery of an older incident uses its confirmed recovery timestamp',async()=>{
 const h=harness({...event,started_at:new Date(NOW-86400000),
  resolved_at:new Date(NOW-3000)});
 const result=await enqueueEligibleNotification(h.client,{...args,eventAction:'resolved'});
 assert.equal(result.status,'enqueued');
});
