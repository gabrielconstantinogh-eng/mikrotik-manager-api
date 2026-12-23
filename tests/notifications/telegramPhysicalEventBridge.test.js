'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createPhysicalEventBridge}=require('../../deploy/stable/telegram-physical-event-bridge');
function fixture({patch={},fail=false,publish=null}={}){
 const now=Date.now(),at=new Date(now-1000).toISOString(),calls=[];
 const row={id:'21',equipment_id:'3',event_type:'equipment_unreachable',severity:'critical',
  interface_id:null,started_at:at,resolved_at:null,status:'offline',last_check_at:at,...patch};
 const client={async query(sql,args){
  calls.push(sql);
  if(sql.includes('UPDATE public.monitoring_settings'))return {rowCount:1};
  if(sql.includes('INSERT INTO public.monitoring_events'))return {rows:[{id:'9'}]};
  if(sql.includes('UPDATE public.monitoring_events'))return {rowCount:1};
  if(sql.includes('FROM public.notification_recipients r'))return {rows:fail?[]:[{id:'1'}]};
  if(sql.includes('SELECT e.id::text'))return {rows:[{equipment_id:'7',event_type:'equipment_unreachable',
   severity:'critical',started_at:at,resolved_at:row.resolved_at,management_status:row.status,last_check_at:at}]};
  if(sql.includes('SELECT o.created_at'))return {rows:[]};
  if(sql.includes('INSERT INTO public.notification_outbox'))return {rows:[{id:'4'}]};
  return {rows:[],rowCount:1};
 },release(){}};
 const bridge=createPhysicalEventBridge({readSource:async()=>row,db:{connect:async()=>client},
  sourceEquipmentId:'3',targetEquipmentId:'7',recipientId:'1',
  armedAt:new Date(now-2000).toISOString(),publish});
 return {bridge,row,calls};
}
test('Physical bridge mirrors confirmed open then recovery of same source event',async()=>{
 const f=fixture();
 assert.equal((await f.bridge.tick()).status,'opened');
 assert.equal((await f.bridge.tick()).status,'waiting');
 f.row.resolved_at=f.row.started_at;f.row.status='online';
 assert.equal((await f.bridge.tick()).status,'resolved');
 assert.equal((await f.bridge.tick()).status,'finished');
 assert.equal(f.calls.filter(x=>x==='COMMIT').length,2);
});
test('Old incidents and stale or unknown observations do not write',async()=>{
 for(const patch of [{started_at:new Date(Date.now()-100000).toISOString()},
  {last_check_at:null},{status:'unknown'},{resolved_at:new Date().toISOString()}]){
  const f=fixture({patch});
  assert.equal((await f.bridge.tick()).status,'waiting');
  assert.equal(f.calls.length,0);
 }
});
test('Unexpected equipment and WAN event are refused',async()=>{
 for(const patch of [{equipment_id:'4'},{event_type:'wan_failover'}]){
  const f=fixture({patch});
  await assert.rejects(f.bridge.tick(),/scope/);
  assert.equal(f.calls.length,0);
 }
});
test('Suppressed delivery rolls back mirror and permits next attempt',async()=>{
 const f=fixture({fail:true});
 await assert.rejects(f.bridge.tick(),/suppressed/);
 assert.ok(f.calls.includes('ROLLBACK'));
 assert.ok(!f.calls.includes('COMMIT'));
});

test('Physical bridge delegates email transitions to injected publisher inside mirror transaction',async()=>{
 const actions=[];
 const f=fixture({publish:async(c,args)=>{
  actions.push(args);assert.equal(typeof c.query,'function');
  return {status:'enqueued',id:args.eventAction==='opened'?'10':'11'};
 }});
 const opened=await f.bridge.tick();assert.equal(opened.outboxId,'10');
 f.row.resolved_at=f.row.started_at;f.row.status='online';
 const resolved=await f.bridge.tick();assert.equal(resolved.outboxId,'11');
 assert.deepEqual(actions,[{eventId:'9',eventAction:'opened',recipientId:'1'},
 {eventId:'9',eventAction:'resolved',recipientId:'1'}]);
 assert.equal(f.calls.filter(x=>x==='COMMIT').length,2);
 assert.ok(!f.calls.some(x=>x.includes('INSERT INTO public.notification_outbox')));
});
test('Injected publisher suppression rolls back physical mirror',async()=>{
 const f=fixture({publish:async()=>({status:'suppressed'})});
 await assert.rejects(f.bridge.tick(),/suppressed/);
 assert.ok(f.calls.includes('ROLLBACK'));assert.ok(!f.calls.includes('COMMIT'));
});
