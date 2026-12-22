'use strict';
const {projectWanIncident}=require('./wanIncidentProjection');
// Caller holds the monitoring_settings lock and has inserted the unique
// transition in the SAME transaction. No independent commit or notification.
async function publishWanIncident(client,equipmentId,event){
 const incident=projectWanIncident(event);
 // A recovery is scoped to the same equipment and cannot close a newer outage.
 if(incident.resolveOutage){
  await client.query(`UPDATE monitoring_events SET resolved_at=$2,
   details=details || jsonb_build_object('recoveryConfirmedAt',$2::timestamptz)
   WHERE equipment_id=$1 AND interface_id IS NULL
   AND event_type='wan_all_links_unavailable' AND resolved_at IS NULL
   AND started_at < $2::timestamptz`,[equipmentId,incident.startedAt]);
 }
 // The partial unique index prevents simultaneous open outage duplicates.
 // Point events are deduplicated by the immutable transition insert upstream.
 await client.query(`INSERT INTO monitoring_events
  (equipment_id,interface_id,event_type,severity,message,details,started_at,resolved_at)
  VALUES($1,NULL,$2,$3,$4,$5::jsonb,$6,$7)
  ON CONFLICT(equipment_id,event_type)
  WHERE interface_id IS NULL AND resolved_at IS NULL DO NOTHING`,
  [equipmentId,incident.eventType,incident.severity,incident.message,
   JSON.stringify(incident.details),incident.startedAt,incident.resolvedAt]);
}
module.exports={publishWanIncident};
