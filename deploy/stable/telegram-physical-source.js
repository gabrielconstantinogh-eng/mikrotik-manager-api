'use strict';
// Fixed SQL only, executed under the existing postgres peer identity.
// No caller-supplied SQL, no production credentials, no persistent grants.
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const exec=promisify(execFile);
const SCOPE="e.id=4 AND e.name='LAB-MIKROTIK' AND e.host='10.11.0.4' AND s.enabled=TRUE";
async function readJson(sql){
 const {stdout}=await exec('/usr/sbin/runuser',['-u','postgres','--','/usr/bin/env',
  '-i','PATH=/usr/bin:/bin','PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=4000 -c lock_timeout=1000',
  '/usr/bin/psql','-X','-w','-h','/run/postgresql','-p','5432','-d','mikrotik_manager',
  '-v','ON_ERROR_STOP=1','-Atq','-c',sql],{timeout:7000,maxBuffer:16384});
 return JSON.parse(stdout.trim());
}
async function baseline(){
 const result=await readJson(`
 SELECT json_build_object('db',current_database(),'port',current_setting('port'),
 'readOnly',current_setting('transaction_read_only'),'equipment',(
 SELECT json_build_object('id',e.id::text,'status',s.status,'lastCheck',s.last_check_at,
 'open', (SELECT count(*) FROM public.monitoring_events v
  WHERE v.equipment_id=e.id AND v.resolved_at IS NULL))
 FROM public.equipments e JOIN public.monitoring_settings s ON s.equipment_id=e.id
 WHERE ${SCOPE}), 'armedAt',statement_timestamp())
 `);
 const e=result.equipment,age=Date.parse(result.armedAt)-Date.parse(e?.lastCheck);
 if(result.db!=='mikrotik_manager'||result.port!=='5432'||result.readOnly!=='on'||
    e?.id!=='4'||e.status!=='online'||e.open!==0||!Number.isFinite(age)||age<0||age>60000)
  throw Error('Physical baseline unavailable');
 return new Date(result.armedAt).toISOString();
}
async function readSource({equipmentId,armedAt,sourceEventId}){
 if(equipmentId!=='4'||typeof armedAt!=='string'||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(armedAt)||
    !Number.isFinite(Date.parse(armedAt))||
    (sourceEventId!==null&&(typeof sourceEventId!=='string'||!/^[1-9][0-9]{0,18}$/.test(sourceEventId))))
  throw Error('Invalid physical source scope');
 const predicate=sourceEventId===null?
  "v.started_at >= '"+armedAt+"'::timestamptz AND v.resolved_at IS NULL":
  "v.id="+sourceEventId+"::bigint";
 const result=await readJson(`
 SELECT json_build_object('readOnly',current_setting('transaction_read_only'),'row',(
 SELECT json_build_object('id',v.id::text,'equipment_id',v.equipment_id::text,
  'event_type',v.event_type,'severity',v.severity,'interface_id',v.interface_id,
  'started_at',v.started_at,'resolved_at',v.resolved_at,
  'status',s.status,'last_check_at',s.last_check_at)
 FROM public.equipments e JOIN public.monitoring_settings s ON s.equipment_id=e.id
 JOIN public.monitoring_events v ON v.equipment_id=e.id
 WHERE ${SCOPE} AND v.event_type='equipment_unreachable' AND v.interface_id IS NULL
 AND ${predicate} ORDER BY v.id LIMIT 1))
 `);
 if(result.readOnly!=='on')throw Error('Source is not read only');
 return result.row;
}
module.exports={baseline,readSource};
