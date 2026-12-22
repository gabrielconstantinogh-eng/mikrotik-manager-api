'use strict';
// Diagnostic storage only. No transitions or alerts are published here.
const idValid=v=>typeof v==='string'&&/^[1-9]\d{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
async function saveWanDiagnostic(database,{equipmentId,observedAt,mainRouteEvidence,probePolicy}){
 if(!idValid(equipmentId)||typeof observedAt!=='string'||!Number.isFinite(Date.parse(observedAt)))
  throw Error('Invalid WAN observation');
 if(!mainRouteEvidence||!['observed','unknown'].includes(mainRouteEvidence.status)||
    (mainRouteEvidence.status==='observed'?!idValid(mainRouteEvidence.interfaceId):mainRouteEvidence.interfaceId!==null))
  throw Error('Invalid main route evidence');
 if(!probePolicy||probePolicy.pathVerified!==false||!['candidate','unknown'].includes(probePolicy.status)||
    (probePolicy.status==='candidate'?probePolicy.reason!==null:
      typeof probePolicy.reason!=='string'||! /^[a-z0-9_]{1,100}$/.test(probePolicy.reason)))
  throw Error('Invalid diagnostic policy evidence');
 const c=await database.connect();
 try{
  await c.query('BEGIN');
  const settings=await c.query('SELECT equipment_id FROM monitoring_settings WHERE equipment_id=$1 AND enabled=TRUE FOR UPDATE',[equipmentId]);
  if(!settings.rowCount){await c.query('COMMIT');return false;}
  if(mainRouteEvidence.interfaceId!==null){
   const link=await c.query("SELECT id FROM monitoring_interfaces WHERE equipment_id=$1 AND id=$2 AND classification IN ('wan_primary','wan_secondary') AND present=TRUE AND disabled=FALSE FOR UPDATE",[equipmentId,mainRouteEvidence.interfaceId]);
   if(!link.rowCount){await c.query('COMMIT');return false;}
  }
  const result=await c.query(`INSERT INTO monitoring_wan_state
   (equipment_id,observed_at,main_route_status,main_interface_id,policy_status,policy_reason,path_verified)
   VALUES($1,$2,$3,$4,$5,$6,FALSE)
   ON CONFLICT(equipment_id) DO UPDATE SET observed_at=EXCLUDED.observed_at,
   main_route_status=EXCLUDED.main_route_status,main_interface_id=EXCLUDED.main_interface_id,
   policy_status=EXCLUDED.policy_status,policy_reason=EXCLUDED.policy_reason,path_verified=FALSE
   WHERE monitoring_wan_state.observed_at < EXCLUDED.observed_at
   RETURNING equipment_id`,[equipmentId,observedAt,mainRouteEvidence.status,mainRouteEvidence.interfaceId,probePolicy.status,probePolicy.reason]);
  await c.query('COMMIT');
  return result.rowCount===1;
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
module.exports={saveWanDiagnostic};
