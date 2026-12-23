'use strict';
const {id}=require('../recipientVault');
const HOUR=3600000,DAY=24*HOUR;
const TYPES=new Set(['link_interface_down','link_internet_down']);
function time(value){
 if(typeof value!=='string'&&!(value instanceof Date))throw Error('Invalid timestamp');
 const n=new Date(value).getTime();
 if(!Number.isFinite(n))throw Error('Invalid timestamp');
 return n;
}
// Input is a complete, trusted history of confirmed events for ONE link,
// plus the last persisted episode notification timestamp for this scope.
// Merge overlapping/touching symptoms; do not count two event types as
// two outages. Open events extend to asOf. No SQL or external effects.
function correlateLinkIncidents({equipmentId,interfaceId,events,asOf,
 lastAlertAt=null,historyComplete=false}={}){
 id(equipmentId,'equipmentId');id(interfaceId,'interfaceId');
 const now=time(asOf);
 if(historyComplete!==true)return {status:'insufficient_history',trigger:false};
 if(!Array.isArray(events)||events.length>20000)throw Error('Invalid history');
 const previous=lastAlertAt===null?null:time(lastAlertAt);
 if(previous!==null&&previous>now)throw Error('Future episode marker');
 const seen=new Map();
 for(const row of events){
  if(row.equipmentId!==equipmentId||row.interfaceId!==interfaceId||!TYPES.has(row.eventType))
   throw Error('Unexpected link scope');
  id(row.eventId,'eventId');
  const start=time(row.startedAt),end=row.resolvedAt===null?now:time(row.resolvedAt);
  if(start>now||end>now||end<start)throw Error('Invalid incident interval');
  const value={start,end,open:row.resolvedAt===null};
  const prior=seen.get(row.eventId);
  if(prior&&JSON.stringify(prior)!==JSON.stringify(value))throw Error('Conflicting event history');
  seen.set(row.eventId,value);
 }
 const merged=[];
 for(const v of [...seen.values()].sort((a,b)=>a.start-b.start||a.end-b.end)){
  const last=merged.at(-1);
  if(last&&v.start<=last.end){last.end=Math.max(last.end,v.end);last.open=last.open||v.open;}
  else merged.push({...v});
 }
 const hourCount=merged.filter(v=>v.start>now-HOUR).length;
 const dayCount=merged.filter(v=>v.start>now-DAY).length;
 const recurring=hourCount>=3||dayCount>=5;
 const newest=merged.at(-1);
 // Conservative one-alert-per-24h scope. A new alert also requires
 // a new episode after the previous alert, not a replay of old history.
 const trigger=recurring&&Boolean(newest)&&
  (previous===null||(now-previous>=DAY&&newest.start>previous));
 return {status:recurring?'recurring':'normal',hourCount,dayCount,trigger,
  reason:trigger?'threshold_reached':recurring?'episode_suppressed':'below_threshold'};
}
module.exports={correlateLinkIncidents};
