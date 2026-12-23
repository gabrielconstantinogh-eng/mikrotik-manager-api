'use strict';
const {id}=require('../recipientVault');
const MAX_WINDOW_MS=26*3600000;
function timestamp(value){
 if(typeof value!=='string'&&!(value instanceof Date))throw Error('Invalid schedule timestamp');
 const date=new Date(value);if(!Number.isFinite(date.getTime()))throw Error('Invalid schedule timestamp');return date;
}
function validatePreferences({urgentEnabled,digestEnabled,sendEmpty,localTime,timezone}={}){
 if([urgentEnabled,digestEnabled,sendEmpty].some(v=>typeof v!=='boolean')||
  typeof localTime!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(localTime)||
  typeof timezone!=='string'||timezone.length>100||
  !/^(UTC|[A-Za-z][A-Za-z0-9_+.-]*(\/[A-Za-z0-9_+.-]+)+)$/.test(timezone))
  throw Error('Invalid email preferences');
 try{new Intl.DateTimeFormat('en',{timeZone:timezone});}catch{throw Error('Invalid timezone');}
 return {urgentEnabled,digestEnabled,sendEmpty,localTime,timezone};
}
async function transaction(pool,work){
 const c=await pool.connect();let destroy=false;
 try{await c.query('BEGIN');const result=await work(c);await c.query('COMMIT');return result;}
 catch{try{await c.query('ROLLBACK');}catch{destroy=true;}throw Error('Digest schedule transaction failed');}
 finally{c.release(destroy);}
}
async function nextBoundary(c,{anchor,timezone,localTime}){
 const start=timestamp(anchor);
 const result=await c.query(`
 SELECT local_date::text AS local_date,due_at FROM public.mkm_next_digest_boundary($1::timestamptz,$2,$3::time)
 `,[start.toISOString(),timezone,localTime]);
 if(result.rows.length!==1)throw Error('Missing digest boundary');
 const row=result.rows[0],due=timestamp(row.due_at);
 if(typeof row.local_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(row.local_date)||
  due<=start||due-start>MAX_WINDOW_MS)throw Error('Unsupported digest boundary');
 return {localDate:row.local_date,dueAt:due.toISOString()};
}
async function lockRecipient(c,{recipientId,actorUserId=null,skipLocked=false}){
 id(recipientId,'recipientId');
 if(actorUserId!==null)id(actorUserId,'actorUserId');
 const result=await c.query(`
 SELECT r.id::text AS id
 FROM public.notification_recipients r JOIN public.users u ON u.id=r.user_id AND u.is_active=TRUE
 WHERE r.id=$1::bigint AND ($2::bigint IS NULL OR r.user_id=$2::bigint)
 AND r.channel='email' AND r.status='verified' AND r.enabled=TRUE
 FOR UPDATE OF r ${skipLocked?'SKIP LOCKED':''} FOR SHARE OF u ${skipLocked?'SKIP LOCKED':''}
 `,[recipientId,actorUserId]);
 return result.rows.length===1;
}
async function readLockedPreferences(c,recipientId){
 const result=await c.query(`
 SELECT urgent_enabled,digest_enabled,send_empty,local_time::text,timezone,
 window_start_at,next_due_at,next_due_at::text AS next_due_exact,window_start_at::text AS window_start_exact,next_local_date::text,statement_timestamp() AS now_at
 FROM public.notification_email_preferences WHERE recipient_id=$1::bigint FOR UPDATE
 `,[recipientId]);
 return result.rows[0]??null;
}
async function cancelPending(c,recipientId){
 await c.query(`
 UPDATE public.notification_digest_runs SET status='cancelled',updated_at=statement_timestamp()
 WHERE recipient_id=$1::bigint AND status='pending'
 `,[recipientId]);
}
function createDigestScheduleRepository({pool}={}){
 if(!pool||typeof pool.connect!=='function')throw Error('Database pool required');
 async function setPreferences({actorUserId,recipientId,...raw}={}){
  id(actorUserId,'actorUserId');id(recipientId,'recipientId');
  const p=validatePreferences(raw);
  return transaction(pool,async c=>{
   if(!await lockRecipient(c,{recipientId,actorUserId}))return {status:'not_authorized'};
   const old=await readLockedPreferences(c,recipientId);
   const zone=await c.query('SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=$1',[p.timezone]);
   if(zone.rows.length!==1)throw Error('Unsupported database timezone');
   const reset=p.digestEnabled&&(!old||!old.digest_enabled||
    old.timezone!==p.timezone||old.local_time.slice(0,5)!==p.localTime);
   let start=null,due=null,date=null;
   if(p.digestEnabled){
    if(reset){
     const clock=await c.query('SELECT statement_timestamp() AS now_at');
     start=timestamp(clock.rows[0].now_at).toISOString();
     const boundary=await nextBoundary(c,{anchor:start,timezone:p.timezone,localTime:p.localTime});
     due=boundary.dueAt;date=boundary.localDate;
    }else{
     start=timestamp(old.window_start_at).toISOString();due=timestamp(old.next_due_at).toISOString();date=old.next_local_date;
    }
   }
   if(reset||!p.digestEnabled)await cancelPending(c,recipientId);
   await c.query(`
    INSERT INTO public.notification_email_preferences(recipient_id,urgent_enabled,digest_enabled,send_empty,
    local_time,timezone,window_start_at,next_due_at,next_local_date)
    VALUES($1::bigint,$2,$3,$4,$5::time,$6,$7::timestamptz,$8::timestamptz,$9::date)
    ON CONFLICT(recipient_id) DO UPDATE SET urgent_enabled=EXCLUDED.urgent_enabled,
    digest_enabled=EXCLUDED.digest_enabled,send_empty=EXCLUDED.send_empty,local_time=EXCLUDED.local_time,
    timezone=EXCLUDED.timezone,window_start_at=EXCLUDED.window_start_at,next_due_at=EXCLUDED.next_due_at,
    next_local_date=EXCLUDED.next_local_date,updated_at=statement_timestamp()
   `,[recipientId,p.urgentEnabled,p.digestEnabled,p.sendEmpty,p.localTime,p.timezone,start,due,date]);
   await c.query(`
    INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,details)
    VALUES($1::bigint,'notifications.email.preferences_updated','notification_recipient',$2::bigint,'{}'::jsonb)
   `,[actorUserId,recipientId]);
   return {status:'updated',nextDueAt:due};
  });
 }
 return Object.freeze({setPreferences});
}
module.exports={createDigestScheduleRepository,validatePreferences,nextBoundary,lockRecipient,readLockedPreferences,transaction,timestamp};
