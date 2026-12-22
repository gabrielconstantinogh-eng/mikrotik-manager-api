'use strict';
// Stage 12.3: pure eligibility policy. The caller must supply observations
// from trusted backend state; no endpoint accepts these fields from clients.
// This module cannot deliver, insert, or mutate incidents.
const EQUIPMENT=new Set([
 'equipment_unreachable','equipment_auth_error','equipment_tls_error','equipment_api_error'
]);
const LINK=new Set([
 'link_interface_down','link_internet_down','link_packet_loss','link_high_latency'
]);
const WAN=new Set([
 'wan_failover','wan_failback','wan_all_links_unavailable','wan_connectivity_restored'
]);
const POINT=new Set(['wan_failover','wan_failback','wan_connectivity_restored']);
const QUALITY=new Set(['link_internet_down','link_packet_loss','link_high_latency']);
const LEVELS={info:0,warning:1,critical:2};
const DEFAULT_COOLDOWN_MS=30*60*1000;

function decideNotification({
 eventType,eventAction,severity,
 recipientVerified=false,alertsEnabled=false,
 managementState='unknown',pathVerified=false,routeScopeVerified=false,
 silencedUntil=null,previous=null,nowMs,cooldownMs=DEFAULT_COOLDOWN_MS
}={}){
 const deny=reason=>Object.freeze({enqueue:false,reason});
 if(!Number.isFinite(nowMs)||!Number.isSafeInteger(cooldownMs)||
    cooldownMs<0||cooldownMs>86400000) return deny('invalid_clock_or_policy');
 if(!EQUIPMENT.has(eventType)&&!LINK.has(eventType)&&!WAN.has(eventType))
  return deny('unsupported_event');
 if(!['opened','resolved','occurred'].includes(eventAction)||
    (POINT.has(eventType)?eventAction!=='occurred':eventAction==='occurred'))
  return deny('invalid_transition');
 if(!Object.hasOwn(LEVELS,severity))return deny('invalid_severity');
 if(recipientVerified!==true||alertsEnabled!==true)return deny('delivery_not_authorized');
 if(silencedUntil!==null){
  const end=typeof silencedUntil==='string' && /Z$/.test(silencedUntil)
   ? Date.parse(silencedUntil):NaN;
  if(!Number.isFinite(end))return deny('silence_unknown');
  if(end>nowMs)return deny('silenced');
 }
 // A management failure is not a provider outage. Do not cascade equipment
 // unreachability into link / WAN notifications.
 if(!EQUIPMENT.has(eventType) && managementState!=='online')
  return deny('management_unavailable');
 if(WAN.has(eventType) && (pathVerified!==true||routeScopeVerified!==true))
  return deny('wan_evidence_unverified');
 if(QUALITY.has(eventType) && pathVerified!==true)
  return deny('quality_path_unverified');
 // Recovery and severity escalation must never be blocked by cooldown.
 const recovery=eventAction==='resolved'||eventType==='wan_failback'||
     eventType==='wan_connectivity_restored';
 if(!recovery&&previous!==null){
  if(!previous||typeof previous!=='object'||Array.isArray(previous))
   return deny('previous_invalid');
  const at=new Date(previous.createdAt).getTime();
  if(!Number.isFinite(at)||at>nowMs)return deny('previous_invalid');
  if(!Object.hasOwn(LEVELS,previous.severity))return deny('previous_invalid');
  if(nowMs-at<cooldownMs&&LEVELS[severity]<=LEVELS[previous.severity])
   return deny('cooldown');
 }
 return Object.freeze({enqueue:true,reason:recovery?'recovery':'eligible'});
}
module.exports={decideNotification,DEFAULT_COOLDOWN_MS};
