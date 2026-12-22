'use strict';
// Lab-only persistence contract. Not imported by the scheduler or public API.
const {advanceWanTransition}=require('./wanTransition');
const {publishWanIncident}=require('../events/wanIncidentPublisher');
const {isFreshObservation}=require('../utils/observationFreshness');
const validId=v=>typeof v==='string'&&/^[1-9]\d{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
async function persistWanTransition(database,{equipmentId,snapshot,nowMs,configurationIdentity}){
 if(!validId(equipmentId)||typeof configurationIdentity!=='string'||!/^[a-f0-9]{64}$/.test(configurationIdentity))
  throw Error('Invalid transition identity');
 if(!isFreshObservation(snapshot?.observedAt,nowMs,60000))return {skipped:true,event:null};
 const c=await database.connect();
 try{
  await c.query('BEGIN');
  const settings=await c.query('SELECT equipment_id FROM monitoring_settings WHERE equipment_id=$1 AND enabled=TRUE FOR UPDATE',[equipmentId]);
  if(!settings.rowCount){await c.query('COMMIT');return {skipped:true,event:null};}
  const prior=await c.query('SELECT * FROM monitoring_wan_transition_state WHERE equipment_id=$1 FOR UPDATE',[equipmentId]);
  const row=prior.rows[0];
  const at=Date.parse(snapshot.observedAt);
  if(row&&at<=new Date(row.last_observation_at).getTime()){
   await c.query('COMMIT');return {skipped:true,event:null};
  }
  const inventory=await c.query("SELECT id::text AS id,classification,present,disabled,alerts_enabled FROM monitoring_interfaces WHERE equipment_id=$1 AND classification IN ('wan_primary','wan_secondary') ORDER BY id FOR UPDATE",[equipmentId]);
  const links=snapshot.links;
  const eligible=Array.isArray(links)&&links.length===2&&inventory.rows.length===2&&
   new Set(links.map(l=>l?.interfaceId)).size===2&&links.every(l=>l&&validId(l.interfaceId)&&inventory.rows.some(i=>i.id===l.interfaceId&&i.classification===l.classification&&i.present===true&&i.disabled===false&&i.alerts_enabled===true));
  // Reset the baseline on configuration changes and uncertainty. Do not reconstruct
  // transitions across intervals without verified evidence.
  const priorState=row&&row.configuration_identity===configurationIdentity?{
   confirmed:row.confirmed_state,pending:row.pending_state,count:row.consecutive_count,
   lastAt:new Date(row.last_observation_at).getTime(),
   identity:eligible?links.map(l=>l.classification+':'+l.interfaceId).sort().join('|'):undefined
  }:null;
  const safe=eligible&&snapshot.routeScopeVerified===true&&links.every(l=>l.pathVerified===true||l.operationalStatus==='down');
  const result=safe?advanceWanTransition(priorState,snapshot,{nowMs}):{
   state:{confirmed:null,pending:null,count:0,lastAt:at},event:null
  };
  // Unknown classification must not bridge an evidence gap.
  const {classifyWanSnapshot}=require('./wanSnapshotClassifier');
  if(safe&&classifyWanSnapshot(snapshot,{nowMs}).state==='unknown'){
   result.state.confirmed=null;result.state.pending=null;result.state.count=0;result.event=null;
  }
  const s=result.state;
  // A freshly reconfirmed healthy baseline may close an existing outage after
  // a gap. Do not fabricate a failback or infer the time connectivity returned.
  if(!result.event && safe && ['primary_active','secondary_active'].includes(s.confirmed) && s.pending===null){
   const classification=classifyWanSnapshot(snapshot,{nowMs});
   if(classification.state===s.confirmed){
    const open=await c.query(`SELECT id FROM monitoring_events WHERE equipment_id=$1
      AND interface_id IS NULL AND event_type='wan_all_links_unavailable'
      AND resolved_at IS NULL AND started_at < $2::timestamptz FOR UPDATE`,[equipmentId,snapshot.observedAt]);
    if(open.rowCount){
     // Reconcile the incident only: no fabricated historical WAN transition.
     await c.query(`UPDATE monitoring_events SET resolved_at=$2,
       details=details || jsonb_build_object('recoveryConfirmedAt',$2::timestamptz,'recoveryReason','baseline_reconfirmed')
       WHERE equipment_id=$1 AND interface_id IS NULL AND event_type='wan_all_links_unavailable'
       AND resolved_at IS NULL AND started_at < $2::timestamptz`,[equipmentId,snapshot.observedAt]);
    }
   }
  }
  await c.query(`INSERT INTO monitoring_wan_transition_state
   (equipment_id,configuration_identity,confirmed_state,pending_state,consecutive_count,last_observation_at)
   VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(equipment_id) DO UPDATE SET
   configuration_identity=EXCLUDED.configuration_identity,confirmed_state=EXCLUDED.confirmed_state,
   pending_state=EXCLUDED.pending_state,consecutive_count=EXCLUDED.consecutive_count,last_observation_at=EXCLUDED.last_observation_at`,
   [equipmentId,configurationIdentity,s.confirmed,s.pending,s.count,new Date(s.lastAt).toISOString()]);
  if(result.event){
   const e=result.event;
   await c.query(`INSERT INTO monitoring_wan_transitions
    (equipment_id,confirmed_at,event_type,from_state,to_state,active_interface_id)
    VALUES($1,$2,$3,$4,$5,$6)`,[equipmentId,e.confirmedAt,e.type,e.from,e.to,e.activeInterfaceId]);
   await publishWanIncident(c,equipmentId,e);
  }
  await c.query('COMMIT');
  return {skipped:false,event:result.event};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
module.exports={persistWanTransition};
