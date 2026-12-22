'use strict';
// Internal projection only; never accepts HTTP input and never publishes notifications.
const definitions=Object.freeze({
 failover:Object.freeze({from:['primary_active'],to:['secondary_active'],type:'wan_failover',severity:'warning',message:'Contingência WAN ativada.',open:false}),
 failback:Object.freeze({from:['secondary_active'],to:['primary_active'],type:'wan_failback',severity:'info',message:'Retorno ao link WAN principal.',open:false}),
 all_links_unavailable:Object.freeze({from:['primary_active','secondary_active'],to:['all_links_unavailable'],type:'wan_all_links_unavailable',severity:'critical',message:'Todos os links WAN monitorados indisponíveis.',open:true}),
 connectivity_restored:Object.freeze({from:['all_links_unavailable'],to:['primary_active','secondary_active'],type:'wan_connectivity_restored',severity:'info',message:'Conectividade WAN restabelecida.',open:false})
});
const validId=v=>typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
function projectWanIncident(event){
 const def=event&&Object.hasOwn(definitions,event.type)?definitions[event.type]:null;
 if(!def||!def.from.includes(event.from)||!def.to.includes(event.to)||
 typeof event.confirmedAt!=='string'||!Number.isFinite(Date.parse(event.confirmedAt))||
 new Date(event.confirmedAt).toISOString()!==event.confirmedAt||
 (def.open?event.activeInterfaceId!==null:!validId(event.activeInterfaceId)))
 throw Error('Invalid confirmed WAN transition');
 return {eventType:def.type,severity:def.severity,message:def.message,
 startedAt:event.confirmedAt,resolvedAt:def.open?null:event.confirmedAt,
 resolveOutage:event.type==='connectivity_restored',
 details:{fromState:event.from,toState:event.to,activeInterfaceId:event.activeInterfaceId,
 confirmedAt:event.confirmedAt,source:'wan_transition'}};
}
module.exports={projectWanIncident};
