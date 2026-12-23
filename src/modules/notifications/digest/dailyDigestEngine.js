'use strict';
const {id}=require('../recipientVault');
const TYPES=new Set(['equipment_unreachable','equipment_auth_error','equipment_tls_error','equipment_api_error',
 'link_interface_down','link_internet_down','link_packet_loss','link_high_latency',
 'wan_failover','wan_failback','wan_all_links_unavailable','wan_connectivity_restored']);
const POINT=new Set(['wan_failover','wan_failback','wan_connectivity_restored']);
const LEVELS={info:0,warning:1,critical:2};
function ms(v){
 if(typeof v!=='string'&&!(v instanceof Date))throw Error('Invalid timestamp');
 const n=new Date(v).getTime();if(!Number.isFinite(n))throw Error('Invalid timestamp');return n;
}
// Pure aggregation of already authorized, eligible historical projections.
// A half-open window [from,to); active state is evaluated just before to.
// Durations are incident-minutes, not availability or unique link downtime.
function buildDailyDigest({from,to,events,authorizedEquipmentIds,historyComplete=false}={}){
 const begin=ms(from),end=ms(to);
 if(end<=begin||end-begin>26*3600000)throw Error('Invalid digest window');
 if(historyComplete!==true)throw Error('Incomplete digest history');
 if(!Array.isArray(events)||events.length>50000||!Array.isArray(authorizedEquipmentIds))
  throw Error('Invalid digest input');
 const allowed=new Set(authorizedEquipmentIds.map(v=>id(v,'equipmentId')));
 const seen=new Map(),groups=new Map();
 let opened=0,resolved=0,ongoing=0,transitions=0;
 for(const row of events){
  id(row.eventId,'eventId');id(row.equipmentId,'equipmentId');
  if(!allowed.has(row.equipmentId))throw Error('Unauthorized digest scope');
  if(row.interfaceId!==null)id(row.interfaceId,'interfaceId');
  if(!TYPES.has(row.eventType)||!Object.hasOwn(LEVELS,row.severity))throw Error('Unsupported digest event');
  const start=ms(row.startedAt),finish=row.resolvedAt===null?null:ms(row.resolvedAt);
  const point=POINT.has(row.eventType);
  if((finish!==null&&finish<start)||(point&&finish!==start))throw Error('Invalid digest interval');
  const clean={equipmentId:row.equipmentId,interfaceId:row.interfaceId,eventType:row.eventType,severity:row.severity,start,finish};
  const serialized=JSON.stringify(clean);
  if(seen.has(row.eventId)){
   if(seen.get(row.eventId)!==serialized)throw Error('Conflicting digest event');
   continue;
  }
  seen.set(row.eventId,serialized);
  if(start>=end||(!point&&finish!==null&&finish<begin)||(point&&start<begin))continue;
  const key=JSON.stringify([row.equipmentId,row.interfaceId,row.eventType]);
  let g=groups.get(key);
  if(!g){g={equipmentId:row.equipmentId,interfaceId:row.interfaceId,eventType:row.eventType,
   severity:row.severity,opened:0,resolved:0,ongoing:0,transitions:0,incidentMs:0};groups.set(key,g);}
  if(LEVELS[row.severity]>LEVELS[g.severity])g.severity=row.severity;
  if(point){g.transitions++;transitions++;continue;}
  if(start>=begin){g.opened++;opened++;}
  if(finish!==null&&finish>=begin&&finish<end){g.resolved++;resolved++;}
  if(finish===null||finish>=end){g.ongoing++;ongoing++;}
  g.incidentMs+=Math.max(0,Math.min(finish??end,end)-Math.max(start,begin));
 }
 const ordered=[...groups.values()].sort((a,b)=>LEVELS[b.severity]-LEVELS[a.severity]||
  b.ongoing-a.ongoing||b.incidentMs-a.incidentMs||
  a.equipmentId.localeCompare(b.equipmentId)||String(a.interfaceId).localeCompare(String(b.interfaceId))||
  a.eventType.localeCompare(b.eventType));
 return {from:new Date(begin).toISOString(),to:new Date(end).toISOString(),
  opened,resolved,ongoing,transitions,affectedEquipmentCount:new Set(ordered.map(g=>g.equipmentId)).size,
  groups:ordered};
}
module.exports={buildDailyDigest};
