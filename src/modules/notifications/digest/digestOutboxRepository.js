'use strict';
const {randomUUID}=require('node:crypto');
const {id}=require('../recipientVault');
const {leaseGuard}=require('../email/emailDeliveryAdapter');
const {transaction,lockRecipient,readLockedPreferences,timestamp}=require('./digestScheduleRepository');
const {buildDailyDigest}=require('./dailyDigestEngine');
const {formatDigest}=require('./digestFormatter');
const {MAX_CATCHUP_MS}=require('./digestScheduler');
const ERRORS=new Set(['PROVIDER_REJECTED','CHANNEL_UNAVAILABLE','RATE_LIMITED','UNKNOWN_OUTCOME','TRANSPORT_TIMEOUT','INTERNAL_DELIVERY_ERROR']);
// Materialization freezes a bounded structured snapshot, never HTML or PII.
// The trusted scope resolver must explicitly attest complete authorized scope.
function createDigestMaterializer({pool,resolveScope,enabled=false,contracts=null}={}){
 if(enabled!==true)return Object.freeze({runOnce:async()=>({status:'disabled'})});
 if(!pool||typeof pool.query!=='function'||typeof pool.connect!=='function'||typeof resolveScope!=='function')
  throw Error('Digest materializer dependencies required');
 async function runOnce(){
  const candidates=await pool.query(`
   SELECT d.id::text,d.recipient_id::text FROM public.notification_digest_runs d
   JOIN public.notification_recipients r ON r.id=d.recipient_id AND r.status='verified' AND r.enabled AND r.channel='email'
   JOIN public.users u ON u.id=r.user_id AND u.is_active
   JOIN public.notification_email_preferences p ON p.recipient_id=r.id AND p.digest_enabled
   WHERE d.status='pending' ORDER BY d.window_end,d.id LIMIT 1
  `);
  const candidate=candidates.rows[0];if(!candidate)return {status:'idle'};
  return transaction(pool,async c=>{
   const recipientId=id(candidate.recipient_id,'recipientId'),runId=id(candidate.id,'runId');
   if(!await (contracts?contracts.lockRecipient:lockRecipient)(c,{recipientId,skipLocked:true}))return {status:'unavailable'};
   const p=await (contracts?contracts.lockPreferences:readLockedPreferences)(c,recipientId);
   if(!p?.digest_enabled)return {status:'unavailable'};
   const rows=contracts?await c.query('SELECT * FROM public.mkm_notify_digest_pending($1::bigint,$2::bigint)',[runId,recipientId]):await c.query(`
    SELECT id::text,window_start,window_end,send_empty,statement_timestamp() AS now_at
    FROM public.notification_digest_runs WHERE id=$1::bigint AND recipient_id=$2::bigint AND status='pending' FOR UPDATE
   `,[runId,recipientId]);
   const d=rows.rows[0];if(!d)return {status:'unavailable'};
   const end=timestamp(d.window_end),now=timestamp(d.now_at);
   if(now-end>MAX_CATCHUP_MS){
    if(contracts){const x=await c.query("SELECT public.mkm_notify_digest_finalize($1::bigint,$2::bigint,'skipped_expired',NULL) AS done",[runId,recipientId]);if(x.rows[0]?.done!==true)return {status:'unavailable'};}else await c.query("UPDATE public.notification_digest_runs SET status='skipped_expired',updated_at=statement_timestamp() WHERE id=$1::bigint",[runId]);
    return {status:'skipped_expired'};
   }
   const scope=await resolveScope(c,{recipientId,from:d.window_start,to:d.window_end});
   if((contracts?scope?.recordedHistoryComplete!==true:scope?.historyComplete!==true)||!Array.isArray(scope.equipmentIds))return {status:'scope_unavailable'};
   const equipmentIds=[...new Set(scope.equipmentIds.map(x=>id(x,'equipmentId')))];
   const events=contracts?await c.query('SELECT * FROM public.mkm_notify_digest_projection($1::bigint,$2::bigint)',[runId,recipientId]):await c.query(`
    SELECT e.id::text AS "eventId",e.equipment_id::text AS "equipmentId",e.interface_id::text AS "interfaceId",
     e.event_type AS "eventType",e.severity,e.started_at AS "startedAt",e.resolved_at AS "resolvedAt"
    FROM public.notification_email_digest_events x JOIN public.monitoring_events e ON e.id=x.event_id
    WHERE x.recipient_id=$1::bigint AND e.equipment_id=ANY($2::bigint[])
      AND x.first_seen_at<=$4::timestamptz AND e.started_at<$4::timestamptz
      AND (e.resolved_at IS NULL OR e.resolved_at>=$3::timestamptz)
    ORDER BY e.id LIMIT 50001
   `,[recipientId,equipmentIds,d.window_start,d.window_end]);
   const snapshot=buildDailyDigest({from:d.window_start,to:d.window_end,events:events.rows,authorizedEquipmentIds:equipmentIds,historyComplete:true});
   if(contracts){snapshot.coverage='recorded_events_only';if(snapshot.groups.length===0)return {status:'scope_unavailable'};}
   const empty=snapshot.groups.length===0;
   const status=empty&&!d.send_empty?'skipped_empty':'queued';
   // Validate renderer before committing the immutable snapshot.
   if(status==='queued')formatDigest(snapshot);
   const json=status==='queued'?JSON.stringify(snapshot):null;
   if(json!==null&&Buffer.byteLength(json)>1900000)throw Error('Digest snapshot too large');
   if(contracts){const x=await c.query('SELECT public.mkm_notify_digest_finalize($1::bigint,$2::bigint,$3,$4::jsonb) AS done',[runId,recipientId,status,json]);if(x.rows[0]?.done!==true)return {status:'scope_unavailable'};}
   else await c.query(`
    UPDATE public.notification_digest_runs SET status=$2,snapshot=$3::jsonb,
    next_attempt_at=CASE WHEN $2='queued' THEN statement_timestamp() ELSE NULL END,updated_at=statement_timestamp()
    WHERE id=$1::bigint
   `,[runId,status,json]);
   return {status,runId};
  });
 }
 return Object.freeze({runOnce});
}
async function claimNext(db,{channel}={}){
 if(channel!=='email')throw Error('Invalid digest channel');
 const result=await db.query(`
  WITH candidate AS (
   SELECT d.id FROM public.notification_digest_runs d
   JOIN public.notification_recipients r ON r.id=d.recipient_id AND r.channel='email' AND r.status='verified' AND r.enabled
   JOIN public.users u ON u.id=r.user_id AND u.is_active
   JOIN public.notification_email_preferences p ON p.recipient_id=r.id AND p.digest_enabled
   WHERE d.window_end+interval '48 hours'>statement_timestamp() AND d.attempt_count<12
   AND d.status='queued' AND d.next_attempt_at<=statement_timestamp()
   ORDER BY d.next_attempt_at,d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
  )
  UPDATE public.notification_digest_runs d SET status='leased',attempt_count=d.attempt_count+1,
  lease_token=$1::uuid,lease_until=statement_timestamp()+interval '60 seconds',updated_at=statement_timestamp()
  FROM candidate c WHERE d.id=c.id
  RETURNING d.id::text,d.recipient_id::text,d.lease_token::text
 `,[randomUUID()]);
 const row=result.rows[0];return row?{id:row.id,digestId:row.id,channel:'email',recipientRef:row.recipient_id,leaseToken:row.lease_token}:null;
}
async function acknowledge(db,{id:runId,token}={}){
 leaseGuard({id:runId,token});
 const res=await db.query(`
  UPDATE public.notification_digest_runs SET status='delivered',delivered_at=statement_timestamp(),
   lease_token=NULL,lease_until=NULL,last_error_code=NULL,updated_at=statement_timestamp()
  WHERE id=$1::bigint AND status='leased' AND lease_token=$2::uuid AND lease_until>statement_timestamp()
   AND window_end+interval '48 hours'>statement_timestamp()
 `,[runId,token]);
 return res.rowCount===1;
}
async function reject(db,{id:runId,token,errorCode,retryAfterSeconds=0}={}){
 leaseGuard({id:runId,token});
 if(!ERRORS.has(errorCode)||!Number.isSafeInteger(retryAfterSeconds)||retryAfterSeconds<0||
  (retryAfterSeconds>0&&errorCode!=='RATE_LIMITED'))throw Error('Invalid digest rejection');
 const result=await db.query(`
  UPDATE public.notification_digest_runs SET
   status=CASE WHEN window_end+interval '48 hours'<=statement_timestamp() THEN 'expired'
    WHEN $3 IN ('PROVIDER_REJECTED','UNKNOWN_OUTCOME','TRANSPORT_TIMEOUT') OR attempt_count>=12 THEN 'dead' ELSE 'queued' END,
   next_attempt_at=LEAST(window_end+interval '48 hours',statement_timestamp()+make_interval(secs=>
    GREATEST($4::double precision,LEAST(3600.0,30.0*power(2.0,(attempt_count-1)::double precision))))),
   lease_token=NULL,lease_until=NULL,last_error_code=$3,updated_at=statement_timestamp()
  WHERE id=$1::bigint AND lease_token=$2::uuid AND status='leased' AND lease_until>statement_timestamp()
  RETURNING status
 `,[runId,token,errorCode,Math.min(retryAfterSeconds,172800)]);
 return result.rows[0]??null;
}
async function sweep(db){
 const result=await db.query(`
  WITH candidates AS (
   SELECT id FROM public.notification_digest_runs
   WHERE (status IN ('pending','queued','leased') AND window_end+interval '48 hours'<=statement_timestamp())
    OR (status='leased' AND lease_until<=statement_timestamp())
   ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_digest_runs d SET status=CASE WHEN d.window_end+interval '48 hours'<=statement_timestamp()
   THEN 'expired' ELSE 'dead' END,last_error_code=CASE WHEN d.status='leased' THEN 'UNKNOWN_OUTCOME' ELSE d.last_error_code END,lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
  FROM candidates c WHERE d.id=c.id
 `);
 return result.rowCount;
}

// Local budget denial occurs before provider I/O. Undo only the current
// claim's attempt increment, fenced by the live token. No retry refund
// for network requests or ambiguous outcomes.
async function deferLocal(db,{id:jobId,token,retryAfterSeconds}={}){
 leaseGuard({id:jobId,token});
 if(!Number.isSafeInteger(retryAfterSeconds)||retryAfterSeconds<1||retryAfterSeconds>2147483647)throw Error('Invalid local delay');
 const result=await db.query(`
  UPDATE public.notification_digest_runs SET status=CASE WHEN window_end+interval '48 hours'<=statement_timestamp() THEN 'expired' ELSE 'queued' END,
   attempt_count=attempt_count-1,lease_token=NULL,lease_until=NULL,
   next_attempt_at=LEAST(window_end+interval '48 hours',statement_timestamp()+make_interval(secs=>$3::double precision)),
   updated_at=statement_timestamp()
  WHERE id=$1::bigint AND status='leased' AND lease_token=$2::uuid
   AND lease_until>statement_timestamp() AND attempt_count>0
  RETURNING status
 `,[jobId,token,retryAfterSeconds]);
 return result.rows[0]??null;
}
module.exports={deferLocal,createDigestMaterializer,claimNext,acknowledge,reject,sweep};
