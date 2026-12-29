'use strict';
const {id}=require('../recipientVault');
const {transaction,timestamp,nextBoundary,lockRecipient,readLockedPreferences}=require('./digestScheduleRepository');
const MAX_CATCHUP_MS=48*3600000;
// Explicitly enabled, no timers, no network, no application registration.
// Each transaction handles exactly one due boundary and advances its cursor
// atomically. A second process skips the locked recipient or sees new cursor.
function createDigestScheduler({pool,enabled=false,restricted=false}={}){
 if(enabled!==true)return Object.freeze({runOnce:async()=>({status:'disabled'})});
 if(!pool||typeof pool.query!=='function'||typeof pool.connect!=='function')throw Error('Database pool required');
 async function scheduleOne(recipientId){
  if(restricted)return (await pool.query('SELECT public.mkm_notify_schedule_due($1::bigint) AS status',[recipientId])).rows[0]?.status;
  return transaction(pool,async c=>{
   if(!await lockRecipient(c,{recipientId,skipLocked:true}))return 'unavailable';
   const p=await readLockedPreferences(c,recipientId);
   if(!p||!p.digest_enabled)return 'unavailable';
   const now=timestamp(p.now_at),due=timestamp(p.next_due_at),start=timestamp(p.window_start_at);
   if(due>now)return 'not_due';
   if(due<=start||due-start>26*3600000)throw Error('Invalid stored window');
   const next=await nextBoundary(c,{anchor:due,timezone:p.timezone,localTime:p.local_time});
   // pg Date truncates microseconds. Preserve the exact locked SQL values
   // for persisted boundaries and the optimistic cursor comparison.
   const exactDue=p.next_due_exact??due.toISOString();
   const exactStart=p.window_start_exact??start.toISOString();
   const status=now-due>MAX_CATCHUP_MS?'skipped_expired':'pending';
   const inserted=await c.query(`
    INSERT INTO public.notification_digest_runs(recipient_id,local_date,timezone,local_time,
     window_start,window_end,send_empty,status)
    VALUES($1::bigint,$2::date,$3,$4::time,$5::timestamptz,$6::timestamptz,$7,$8)
    ON CONFLICT DO NOTHING RETURNING id::text
   `,[recipientId,p.next_local_date,p.timezone,p.local_time,exactStart,exactDue,p.send_empty,status]);
   const advanced=await c.query(`
    UPDATE public.notification_email_preferences SET window_start_at=$2::timestamptz,
     next_due_at=$3::timestamptz,next_local_date=$4::date,updated_at=statement_timestamp()
    WHERE recipient_id=$1::bigint AND digest_enabled=TRUE AND next_due_at=$2::timestamptz
   `,[recipientId,exactDue,next.dueAt,next.localDate]);
   if(advanced.rowCount!==1)throw Error('Digest cursor conflict');
   return inserted.rowCount===1?status:'duplicate';
  });
 }
 async function runOnce({limit=25}={}){
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('Invalid digest batch size');
  const candidates=await pool.query(`
   SELECT p.recipient_id::text AS recipient_id FROM public.notification_email_preferences p
   JOIN public.notification_recipients r ON r.id=p.recipient_id AND r.channel='email'
    AND r.status='verified' AND r.enabled=TRUE
   JOIN public.users u ON u.id=r.user_id AND u.is_active=TRUE
   WHERE p.digest_enabled=TRUE AND p.next_due_at<=statement_timestamp()
   ORDER BY p.next_due_at,p.recipient_id LIMIT $1
  `,[limit]);
  const counts={pending:0,skipped_expired:0,duplicate:0,unavailable:0,not_due:0};
  for(const row of candidates.rows)counts[await scheduleOne(id(row.recipient_id,'recipientId'))]++;
  return {status:'completed',...counts};
 }
 return Object.freeze({runOnce});
}
module.exports={createDigestScheduler,MAX_CATCHUP_MS};
