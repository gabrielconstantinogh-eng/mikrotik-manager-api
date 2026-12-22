'use strict';

// Read-only bridge from the existing availabilityProbe result.
// It does not change the scheduler's status or the equipment event machine.
const {diagnoseManagementPath}=require('./managementPathDiagnosis');

function diagnoseAvailabilityResult(probeResult,{
 observedAt,nowMs,tunnelObservation=null,wanSnapshot=null,maxAgeMs=60000
}={}){
 let restObservation=null;
 if(probeResult && typeof probeResult==='object' && !Array.isArray(probeResult)){
  if(probeResult.error===null){
   restObservation={observedAt,outcome:'success'};
  }else if(probeResult.error && typeof probeResult.error==='object'){
   const code=probeResult.error.code;
   // Local exceptions without an explicit RouterOS/transport code are not
   // evidence of equipment unreachability.
   restObservation={observedAt,outcome:'error',errorCode:code};
  }
 }
 return diagnoseManagementPath({
  restObservation,tunnelObservation,wanSnapshot,nowMs,maxAgeMs
 });
}
module.exports={diagnoseAvailabilityResult};
