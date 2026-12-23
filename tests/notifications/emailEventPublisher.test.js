'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createEmailEventPublisher}=require('../../src/modules/notifications/email/emailEventPublisher');
function fixture({type='equipment_unreachable',action='opened',accepted=false,authorized=true,path=true,urgent=true,digest=true}={}){
 const now='2026-12-23T21:00:00.000Z',calls=[];
 const event={id:'25',equipment_id:'4',interface_id:type.startsWith('link_')?'8':null,event_type:type,
  severity:type==='link_packet_loss'?'warning':'critical',started_at:'2026-12-23T20:59:00.000Z',
  resolved_at:action==='resolved'?now:null,management_status:'online',last_check_at:now,now_at:now};
 const c={async query(sql,args){calls.push({sql,args});
  if(sql.includes('FOR UPDATE OF r'))return {rows:[{id:'2'}]};
  if(sql.includes('FROM public.notification_email_preferences')&&sql.includes('FOR UPDATE'))return {rows:[{urgent_enabled:urgent,digest_enabled:digest}]};
  if(sql.includes('FOR SHARE OF e,s'))return {rows:[event]};
  if(sql.includes('SELECT status FROM public.notification_outbox'))return {rows:accepted?[{status:'delivered'}]:[]};
  if(sql.includes('SELECT o.created_at'))return {rows:[]};
  if(sql.includes('INSERT INTO public.notification_outbox'))return {rows:[{id:'10'}]};
  return {rows:[],rowCount:1};
 }};
 const publish=createEmailEventPublisher({authorizeEquipment:async()=>authorized,readEvidence:async()=>({pathVerified:path})});
 return {calls,run:()=>publish(c,{eventId:'25',recipientId:'2',eventAction:action})};
}
test('urgent event and digest reference are persisted in caller transaction',async()=>{
 const f=fixture();assert.equal((await f.run()).status,'enqueued');
 assert.ok(f.calls.some(x=>x.sql.includes('INSERT INTO public.notification_email_digest_events')));
 assert.ok(f.calls.some(x=>x.sql.includes('INSERT INTO public.notification_outbox')));
 assert.ok(!f.calls.some(x=>x.sql==='COMMIT'));
});
test('minor event stays out of urgent queue; unverified path stays out of both',async()=>{
 for(const path of [true,false]){
  const f=fixture({type:'link_packet_loss',path});assert.equal((await f.run()).status,path?'digest_recorded':'suppressed');
  assert.equal(f.calls.some(x=>x.sql.includes('INSERT INTO public.notification_email_digest_events')),path);
  assert.ok(!f.calls.some(x=>x.sql.includes('INSERT INTO public.notification_outbox')));
 }
});
test('recovery sends immediately only after accepted opening',async()=>{
 for(const accepted of [true,false]){
  const f=fixture({action:'resolved',accepted});assert.equal((await f.run()).status,accepted?'enqueued':'digest_recorded');
 }
});
test('scope authorization requires literal true',async()=>{
 for(const authorized of [false,{allowed:true}]){
  const f=fixture({authorized});assert.equal((await f.run()).status,'suppressed');
  assert.ok(!f.calls.some(x=>x.sql.includes('INSERT INTO public.notification_email_digest_events')));
 }
});
