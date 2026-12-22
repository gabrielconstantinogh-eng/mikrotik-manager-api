'use strict';

// Pure, opt-in diagnostic contract. Never writes incidents or promotes WAN
// path verification. REST connectivity is not proof of tunnel or WAN health.
const {isFreshObservation}=require('../utils/observationFreshness');
const {classifyWanSnapshot}=require('../network/wanSnapshotClassifier');

const UNREACHABLE=new Set([
 'CONNECTION_ERROR','TIMEOUT','ETIMEDOUT','ECONNREFUSED','ECONNRESET',
 'EHOSTUNREACH','ENETUNREACH','ENETDOWN','EHOSTDOWN'
]);
const TRANSPORT=new Set([
 'MONITOR_TRANSPORT_UNAVAILABLE','MONITOR_TRANSPORT_TIMEOUT',
 'MONITOR_TRANSPORT_DENIED','MONITOR_TRANSPORT_PROTOCOL',
 'MONITOR_TRANSPORT_CONFIG','MONITOR_TRANSPORT_POLICY_UNAVAILABLE'
]);
const TLS=new Set([
 'CERT_HAS_EXPIRED','CERT_NOT_YET_VALID',
 'DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN',
 'UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
 'ERR_TLS_CERT_ALTNAME_INVALID'
]);

function restState(observation,nowMs,maxAgeMs){
 if(!isFreshObservation(observation?.observedAt,nowMs,maxAgeMs))
  return 'unknown';
 if(observation.outcome==='success' && observation.errorCode===undefined)
  return 'reachable';
 if(observation.outcome!=='error'||typeof observation.errorCode!=='string')
  return 'unknown';
 const code=observation.errorCode;
 if(UNREACHABLE.has(code))return 'unreachable';
 if(TRANSPORT.has(code))return 'transport_error';
 if(code==='AUTH_ERROR')return 'auth_error';
 if(TLS.has(code)||code.startsWith('ERR_TLS_')||code.startsWith('ERR_SSL_'))
  return 'tls_error';
 return 'api_error';
}

// Handshake age, keepalive and RX/TX from REST are telemetry, NOT an
// independent probe of the VPS-to-router WireGuard path.
function tunnelState(observation,nowMs,maxAgeMs){
 if(!isFreshObservation(observation?.observedAt,nowMs,maxAgeMs) ||
    observation.method!=='independent_authenticated_tunnel_probe')
  return 'unknown';
 if(observation.outcome==='success')return 'reachable';
 if(observation.outcome==='failure')return 'unreachable';
 return 'unknown';
}

function diagnoseManagementPath({
 restObservation=null,tunnelObservation=null,wanSnapshot=null,
 nowMs,maxAgeMs=60000
}={}){
 if(!Number.isFinite(nowMs)||!Number.isFinite(maxAgeMs)||maxAgeMs<0)
  throw Error('Invalid diagnostic clock');

 const rest=restState(restObservation,nowMs,maxAgeMs);
 const tunnel=tunnelState(tunnelObservation,nowMs,maxAgeMs);
 const wan=classifyWanSnapshot(wanSnapshot,{nowMs,maxAgeMs}).state;
 let reason='insufficient_evidence';
 if(rest==='reachable')reason='rest_reachable_now';
 else if(rest==='auth_error')reason='rest_authentication_failure';
 else if(rest==='tls_error')reason='rest_tls_failure';
 else if(rest==='transport_error')reason='local_transport_failure';
 else if(rest==='api_error')reason='rest_api_failure';
 else if(rest==='unreachable'&&tunnel==='reachable')reason='rest_unreachable_tunnel_reachable';
 else if(rest==='unreachable'&&tunnel==='unreachable')reason='rest_and_tunnel_unreachable';
 else if(rest==='unreachable')reason='rest_unreachable_cause_unknown';

 return Object.freeze({
  rest,tunnel,wan,reason,
  // Never infer an internet outage or recover a WAN incident from the
  // absence of an authenticated REST response.
  wanFailureInferredFromRest:false
 });
}
module.exports={diagnoseManagementPath};
