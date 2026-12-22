'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {persistWanTransition}=require('../../../src/modules/monitoring/network/wanTransitionRepository');
const base=Date.parse('2026-12-15T12:00:00Z');
const identity='a'.repeat(64);
function sample(seconds,mode='primary',config=identity){
 const nowMs=base+seconds*1000;
 const observedAt=new Date(nowMs).toISOString();
 return {equipmentId:'4',nowMs,configurationIdentity:config,snapshot:{
 observedAt,equipmentStatus:mode==='unknown'?'offline':'online',
 topology:'ipv4_simple_failover',routeScopeVerified:true,
 links:['wan_primary','wan_secondary'].map((classification,i)=>({
 interfaceId:String(i+1),classification,observedAt,
 activeMainRoute:mode==='primary'?i===0:mode==='secondary'?i===1:false,
 operationalStatus:'up',pathVerified:true,
 internetStatus:mode==='down'||(mode==='secondary'&&i===0)?'offline':'online',
 packetLoss:mode==='down'||(mode==='secondary'&&i===0)?100:0
 }))}};
}
function harness(){
 let state=null,events=[],incidents=[],draft,history,published;
 const h={calls:[],enabled:true,alerts:true,fail:false,failPublish:false};
 h.database={connect:async()=>({
 async query(sql,args){
  h.calls.push(sql);
  if(sql==='BEGIN'){draft=state;history=events.slice();published=incidents.map(i=>({...i}));}
  else if(sql.includes('FROM monitoring_settings'))return {rowCount:+h.enabled};
  else if(sql.includes('FROM monitoring_wan_transition_state'))return {rows:draft?[draft]:[]};
  else if(sql.includes('FROM monitoring_interfaces'))return {rows:['wan_primary','wan_secondary'].map((classification,i)=>({id:String(i+1),classification,present:true,disabled:false,alerts_enabled:h.alerts}))};
  else if(sql.includes('INSERT INTO monitoring_wan_transition_state')){
   draft={configuration_identity:args[1],confirmed_state:args[2],pending_state:args[3],consecutive_count:args[4],last_observation_at:args[5]};
  }else if(sql.includes('INSERT INTO monitoring_wan_transitions')){
   if(h.fail)throw Error('fixture insert failure');
   history.push(args);
  }else if(sql.includes('SELECT id FROM monitoring_events')){
   const open=published.filter(i=>i.type==='wan_all_links_unavailable'&&i.resolved===null&&i.started<args[1]);
   return {rowCount:open.length,rows:open};
  }else if(sql.includes('UPDATE monitoring_events')){
   for(const i of published)if(i.type==='wan_all_links_unavailable'&&i.resolved===null&&i.started<args[1])i.resolved=args[1];
  }else if(sql.includes('INSERT INTO monitoring_events')){
   if(h.failPublish)throw Error('fixture publish failure');
   if(args[1]!=='wan_all_links_unavailable'||!published.some(i=>i.type===args[1]&&i.resolved===null))published.push({type:args[1],started:args[5],resolved:args[6]});
  }else if(sql==='COMMIT'){state=draft;events=history;incidents=published;}
  else if(sql==='ROLLBACK'){draft=state;history=events.slice();}
  return {rowCount:1};
 },
 release(){h.calls.push('release');}
 })};
 h.run=(...args)=>persistWanTransition(h.database,sample(...args));
 h.state=()=>state;h.events=()=>events;h.incidents=()=>incidents;
 return h;
}
async function baseline(h){await h.run(0);await h.run(30);}
test('baseline, failover, failback and total outage/recovery persist exactly once',async()=>{
 const h=harness();await baseline(h);
 assert.equal(h.state().confirmed_state,'primary_active');
 assert.equal(h.events().length,0);
 for(const [seconds,mode,type] of [[60,'secondary','failover'],[120,'primary','failback'],[180,'down','all_links_unavailable'],[240,'primary','connectivity_restored']]){
  assert.equal((await h.run(seconds,mode)).event,null);
  assert.equal((await h.run(seconds+30,mode)).event.type,type);
  assert.equal((await h.run(seconds+30,mode)).skipped,true);
 }
 assert.deepEqual(h.events().map(e=>e[2]),['failover','failback','all_links_unavailable','connectivity_restored']);
});
test('unknown breaks baseline and cannot fabricate a failover',async()=>{
 const h=harness();await baseline(h);await h.run(60,'secondary');await h.run(90,'unknown');
 assert.equal(h.state().confirmed_state,null);
 await h.run(120,'secondary');assert.equal((await h.run(150,'secondary')).event,null);
 assert.equal(h.events().length,0);
});
test('new configuration establishes baseline without event',async()=>{
 const h=harness();await baseline(h);const next='b'.repeat(64);
 await h.run(60,'secondary',next);await h.run(90,'secondary',next);
 assert.equal(h.events().length,0);assert.equal(h.state().configuration_identity,next);
});
test('disabled alerts clear confirmation',async()=>{
 const h=harness();await baseline(h);h.alerts=false;await h.run(60,'secondary');
 assert.equal(h.state().confirmed_state,null);assert.equal(h.events().length,0);
});
test('disabled monitoring skips persistence',async()=>{
 const h=harness();h.enabled=false;assert.equal((await h.run(0)).skipped,true);assert.equal(h.state(),null);
});
test('unverified snapshot never creates transition',async()=>{
 const h=harness();await baseline(h);const s=sample(60,'secondary');s.snapshot.links[0].pathVerified=false;
 await persistWanTransition(h.database,s);assert.equal(h.state().confirmed_state,null);assert.equal(h.events().length,0);
});
test('older observation cannot overwrite state',async()=>{
 const h=harness();await baseline(h);assert.equal((await h.run(15,'secondary')).skipped,true);
 assert.equal(h.state().confirmed_state,'primary_active');
});
test('event insert failure rolls back state and history',async()=>{
 const h=harness();await baseline(h);await h.run(60,'secondary');h.fail=true;
 await assert.rejects(h.run(90,'secondary'),/fixture insert failure/);
 assert.equal(h.state().pending_state,'secondary_active');assert.equal(h.events().length,0);
 assert.deepEqual(h.calls.slice(-2),['ROLLBACK','release']);
 h.fail=false;assert.equal((await h.run(90,'secondary')).event.type,'failover');
});
test('stale snapshot skipped before database access',async()=>{
 const h=harness();const s=sample(0);s.nowMs+=60001;
 assert.equal((await persistWanTransition(h.database,s)).skipped,true);assert.equal(h.calls.length,0);
});

test('transition and incident rollback together when publication fails',async()=>{
 const h=harness();await baseline(h);await h.run(60,'secondary');h.failPublish=true;
 await assert.rejects(h.run(90,'secondary'),/fixture publish failure/);
 assert.equal(h.state().pending_state,'secondary_active');
 assert.equal(h.events().length,0);assert.equal(h.incidents().length,0);
 h.failPublish=false;await h.run(90,'secondary');await h.run(90,'secondary');
 assert.equal(h.events().length,1);assert.equal(h.incidents().length,1);
});
test('outage and confirmed recovery close the same incident',async()=>{
 const h=harness();await baseline(h);await h.run(60,'down');await h.run(90,'down');
 assert.equal(h.incidents()[0].resolved,null);
 await h.run(120,'primary');assert.equal(h.incidents()[0].resolved,null);
 await h.run(150,'primary');
 assert.equal(h.incidents()[0].resolved,sample(150).snapshot.observedAt);
 assert.equal(h.incidents()[1].type,'wan_connectivity_restored');
});
test('gap recovery needs two observations and does not fabricate transition',async()=>{
 const h=harness();await baseline(h);await h.run(60,'down');await h.run(90,'down');
 await h.run(120,'unknown');await h.run(300,'primary');
 assert.equal(h.incidents()[0].resolved,null);
 await h.run(330,'primary');
 assert.equal(h.incidents()[0].resolved,sample(330).snapshot.observedAt);
 assert.equal(h.events().length,1);assert.equal(h.incidents().length,1);
});
