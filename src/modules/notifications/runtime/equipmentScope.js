'use strict';
const {id}=require('../recipientVault');
function createEquipmentScope(mode='publisher'){
 const fn={publisher:'mkm_notify_scope_authorized',telegram:'mkm_notify_telegram_authorized',email:'mkm_notify_email_authorized',digest:'mkm_notify_email_authorized'}[mode];
 if(!['publisher','telegram','email','digest'].includes(mode))throw Error('Invalid scope mode');
 async function authorizeEquipment(db,{recipientId,equipmentId}={}){
  const res=await db.query('SELECT public.'+fn+'($1::bigint,$2::bigint) AS allowed',
   [id(recipientId,'recipientId'),id(equipmentId,'equipmentId')]);
  return res.rows?.length===1&&res.rows[0].allowed===true;
 }
 async function listRecipients(db,{equipmentId,capturedAt,limit}={}){
  id(equipmentId,'equipmentId');
  if(!(capturedAt instanceof Date)&&typeof capturedAt!=='string')throw Error('Invalid capture time');
  if(!Number.isFinite(new Date(capturedAt).getTime())||!Number.isSafeInteger(limit)||limit<1||limit>101)
   throw Error('Invalid scope request');
  const res=await db.query('SELECT * FROM public.mkm_notify_scope_recipients($1::bigint,$2::timestamptz,$3::integer)',[equipmentId,capturedAt,limit]);
  if(!Array.isArray(res.rows)||res.rows.length>limit)throw Error('Invalid scope response');
  return res.rows.map(r=>{if(!['email','telegram'].includes(r.channel))throw Error('Invalid scope channel');return {id:id(r.id,'recipientId'),channel:r.channel};});
 }
 async function resolveScope(db,{recipientId,from,to}={}){
  if(mode==='digest'&&from!==undefined&&to!==undefined){
   const result=await db.query('SELECT * FROM public.mkm_notify_digest_recorded_scope($1::bigint,$2::timestamptz,$3::timestamptz)',[id(recipientId,'recipientId'),from,to]);
   if(!Array.isArray(result.rows)||result.rows.length>10000)throw Error('Invalid recorded scope');
   return {equipmentIds:result.rows.map(r=>id(r.equipment_id,'equipmentId')),historyComplete:false,recordedHistoryComplete:result.rows.length>0};
  }
  const res=await db.query('SELECT * FROM public.mkm_notify_scope_equipment($1::bigint)',[id(recipientId,'recipientId')]);
  if(!Array.isArray(res.rows)||res.rows.length>10000)throw Error('Invalid digest scope');
  return {equipmentIds:res.rows.map(r=>id(r.equipment_id,'equipmentId')),historyComplete:false};
 }
 return Object.freeze({authorizeEquipment,listRecipients,resolveScope});
}
module.exports={createEquipmentScope};
