'use strict';
// Laboratory only. Source is a read-only projection of the existing physical
// monitor's confirmed events. Target is a disposable notification QA database.
// This is deliberately NOT a production publisher or transactional source hook.
const {id}=require('../../src/modules/notifications/recipientVault');
const {enqueueForVerifiedRecipient}=require('../../src/modules/notifications/recipientAuthorization');

function createPhysicalEventBridge({readSource,db,sourceEquipmentId,targetEquipmentId,recipientId,armedAt,publish=null}={}){
 if(typeof readSource!=='function'||!db||typeof db.connect!=='function'||(publish!==null&&typeof publish!=='function'))
  throw Error('Physical bridge dependencies required');
 for(const [name,value] of Object.entries({sourceEquipmentId,targetEquipmentId,recipientId}))id(value,name);
 const armed=Date.parse(armedAt);
 if(!Number.isFinite(armed))throw Error('Invalid lab start');
 let sourceEventId=null,targetEventId=null,finished=false,running=false;
 async function tick(){
  if(finished)return {status:'finished'};
  if(running)return {status:'busy'};
  running=true;
  try{
   const now=Date.now();
   const row=await readSource({equipmentId:sourceEquipmentId,armedAt,sourceEventId});
   if(!row)return {status:'waiting'};
   if(row.equipment_id!==sourceEquipmentId||row.event_type!=='equipment_unreachable'||
      row.severity!=='critical'||row.interface_id!==null)
    throw Error('Unexpected physical event scope');
   id(row.id,'sourceEventId');
   if(sourceEventId!==null&&row.id!==sourceEventId)throw Error('Physical event changed');
   const start=Date.parse(row.started_at);
   const check=Date.parse(row.last_check_at);
   if(!Number.isFinite(start)||start<armed||start>now||
      !Number.isFinite(check)||check<start||check>now||now-check>60000)
    return {status:'waiting'};
   const action=sourceEventId===null?'opened':'resolved';
   if(action==='opened'&&(row.resolved_at!==null||row.status!=='offline'))
    return {status:'waiting'};
   const end=row.resolved_at===null?null:Date.parse(row.resolved_at);
   if(action==='resolved'&&(end===null||!Number.isFinite(end)||end<start||
      end>now||check<end||row.status!=='online'))return {status:'waiting'};
   const effective=action==='opened'?start:end;
   if(now-effective>300000)throw Error('Physical transition is stale');
   const c=await db.connect();
   let committed=false,nextId=targetEventId;
   try{
    await c.query('BEGIN');
    const settings=await c.query(`
     UPDATE public.monitoring_settings SET status=$2,last_check_at=$3
     WHERE equipment_id=$1::bigint AND enabled=TRUE
    `,[targetEquipmentId,row.status,new Date(check).toISOString()]);
    if(settings.rowCount!==1)throw Error('Missing disposable equipment settings');
    if(action==='opened'){
     const inserted=await c.query(`
      INSERT INTO public.monitoring_events(equipment_id,event_type,severity,message,started_at,details)
      VALUES($1,'equipment_unreachable','critical','Physical lab observation',$2,
       jsonb_build_object('source','physical_lab_read_only','sourceEventId',$3::text))
      RETURNING id::text
     `,[targetEquipmentId,new Date(start).toISOString(),row.id]);
     nextId=inserted.rows[0].id;
    }else{
     const updated=await c.query(`
      UPDATE public.monitoring_events SET resolved_at=$2
      WHERE id=$1::bigint AND equipment_id=$3::bigint AND resolved_at IS NULL
     `,[targetEventId,new Date(end).toISOString(),targetEquipmentId]);
     if(updated.rowCount!==1)throw Error('Physical mirror recovery conflict');
    }
    const outcome=publish===null?await enqueueForVerifiedRecipient(c,{
     eventId:nextId,eventAction:action,channel:'telegram',recipientRef:recipientId
    }):await publish(c,{eventId:nextId,eventAction:action,recipientId});
    if(outcome.status!=='enqueued')throw Error('Physical notification suppressed or duplicated');
    await c.query('COMMIT');committed=true;
    sourceEventId=row.id;targetEventId=nextId;
    if(action==='resolved')finished=true;
    return {status:action,eventId:nextId,sourceEventId:row.id,outboxId:outcome.id};
   }finally{
    try{if(!committed)await c.query('ROLLBACK');}finally{c.release();}
   }
  }finally{running=false;}
 }
 return Object.freeze({tick});
}
module.exports={createPhysicalEventBridge};
