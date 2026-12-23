'use strict';
const {decideNotification}=require('../notificationPolicy');
const URGENT=new Set(['equipment_unreachable','equipment_auth_error','equipment_tls_error','equipment_api_error','wan_all_links_unavailable']);
const DOWN=new Set(['link_interface_down','link_internet_down']);
// Pure routing decision; only trusted persisted observations and recipient
// preferences may be supplied. Does not grant authorization or enqueue.
function decideEmailNotification(input={}){
 const {urgentEnabled=false,digestEnabled=false,openingAccepted=false,
  recurrenceTriggered=false, redundancyVerified=false}=input;
 // Cooldown is applied only to immediate delivery, not historical aggregation.
 const eligible=decideNotification({...input,previous:null});
 if(!eligible.enqueue)return {route:'none',reason:eligible.reason};
 const digest=reason=>({route:digestEnabled===true?'digest':'none',reason});
 let immediate=false;
 if(input.eventAction==='resolved'){
  // No standalone recovery email for a failure never accepted by provider.
  immediate=openingAccepted===true;
 }else if(URGENT.has(input.eventType)){
  immediate=true;
 }else if(DOWN.has(input.eventType)){
  // Unknown redundancy is not proof of an outage, nor proof of a healthy
  // alternative. Keep confirmed link failures visible, without claiming WAN loss.
  immediate=recurrenceTriggered===true||
   (input.severity==='critical'&&redundancyVerified!==true);
 }
 if(!immediate)return digest('daily_summary');
 if(urgentEnabled!==true)return digest('urgent_disabled');
 const delivery=decideNotification(input);
 if(!delivery.enqueue)return digest(delivery.reason);
 return {route:'immediate',reason:input.eventAction==='resolved'?'paired_recovery':
  recurrenceTriggered===true&&DOWN.has(input.eventType)?'recurring_link':'priority_incident'};
}
module.exports={decideEmailNotification};
