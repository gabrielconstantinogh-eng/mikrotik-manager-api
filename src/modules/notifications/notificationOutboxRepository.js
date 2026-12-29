'use strict';
const {randomUUID}=require('node:crypto');
const {buildNotificationIntent}=require('./notificationIntent');

// This repository is deliberately NOT imported by app.js or the monitoring
// scheduler. Stage 12.3 SQL has no application grants and no worker deployment.
const LEASE_SECONDS=60;
const ERROR_CODES=new Set([
 'CHANNEL_UNAVAILABLE','RATE_LIMITED','PROVIDER_REJECTED',
 'TRANSPORT_TIMEOUT','UNKNOWN_OUTCOME','INTERNAL_DELIVERY_ERROR'
]);
const PERMANENT=new Set(['PROVIDER_REJECTED']);
function deliveryId(id){
 if(typeof id!=='string'||!/^[1-9][0-9]{0,18}$/.test(id)||
    BigInt(id)>9223372036854775807n)throw Error('Invalid delivery id');
 return id;
}
function leaseToken(token){
 if(typeof token!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(token))
  throw Error('Invalid lease token');
 return token;
}
function requireDb(db){
 if(!db||typeof db.query!=='function')throw Error('Database client required');
 return db;
}
function readLeased(row){
 if(!row)return null;
 return Object.freeze({
  id:String(row.id),eventId:String(row.event_id),
  eventAction:row.event_action,channel:row.channel,
  recipientRef:row.recipient_ref,attemptCount:row.attempt_count,
  leaseToken:row.lease_token,leaseUntil:row.lease_until,
  expiresAt:row.expires_at
 });
}

// Called only inside the SAME transaction that confirms the event. No own
// BEGIN/COMMIT: caller is responsible for transaction and trusted recipient
// binding. ON CONFLICT does not turn failed delivery into a second intention.
async function insertIntent(client,{eventId,eventAction,channel,recipientRef,expiresAt}={}){
 requireDb(client);
 const intent=buildNotificationIntent({eventId,eventAction,channel,recipientRef});
 if(typeof expiresAt!=='string'||!Number.isFinite(Date.parse(expiresAt))||
    !/Z$/.test(expiresAt))throw Error('Invalid expiration');
 const res=await client.query(`
  INSERT INTO public.notification_outbox
   (event_id,event_action,channel,recipient_ref,idempotency_key,expires_at)
  SELECT $1::bigint,$2,$3,$4,$5,$6::timestamptz
  FROM public.monitoring_events e
  JOIN public.notification_recipients r
    ON r.id=$4::bigint AND r.channel=$3
    AND r.status='verified' AND r.enabled=TRUE
  JOIN public.users u
    ON u.id=r.user_id AND u.is_active=TRUE
  WHERE e.id=$1::bigint
  AND (
    ($2='opened' AND e.resolved_at IS NULL)
    OR ($2='resolved' AND e.resolved_at IS NOT NULL)
    OR ($2='occurred' AND e.event_type IN
        ('wan_failover','wan_failback','wan_connectivity_restored')
        AND e.resolved_at IS NOT NULL)
  )
  AND e.started_at<=$6::timestamptz
  ON CONFLICT DO NOTHING RETURNING id::text AS id
 `,[intent.eventId,intent.eventAction,intent.channel,
    intent.recipientRef,intent.idempotencyKey,expiresAt]);
 return res.rows[0]?.id??null;
}

// Single atomic operation per claim; SKIP LOCKED prevents double-claim by
// concurrent workers. Lease expiry is reclaimable; at-least-once semantics.
async function claimNext(db,{channel}={}){
 requireDb(db);
 if(channel!=='telegram'&&channel!=='email')throw Error('Invalid worker channel');
 const token=randomUUID();
 const result=await db.query(`
  WITH candidate AS (
   SELECT o.id FROM public.notification_outbox o
   JOIN public.notification_recipients r
     ON r.id=o.recipient_id AND r.channel=o.channel
     AND r.status='verified' AND r.enabled=TRUE
   JOIN public.users u ON u.id=r.user_id AND u.is_active=TRUE
   WHERE o.channel=$3
     AND o.expires_at>statement_timestamp() AND o.attempt_count<12
   AND (
     (o.status='queued' AND o.not_before<=statement_timestamp()
        AND o.next_attempt_at<=statement_timestamp())
     OR (o.channel='telegram' AND o.status='leased' AND o.lease_until<=statement_timestamp())
   )
   ORDER BY o.next_attempt_at,o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED
  )
  UPDATE public.notification_outbox o SET
   status='leased',attempt_count=o.attempt_count+1,
   lease_token=$1::uuid,
   lease_until=statement_timestamp()+($2::integer*interval '1 second'),
   updated_at=statement_timestamp()
  FROM candidate c WHERE o.id=c.id
  RETURNING o.id::text,o.event_id::text,o.event_action,o.channel,
   o.recipient_ref,o.attempt_count,o.lease_token::text,o.lease_until,o.expires_at
 `,[token,LEASE_SECONDS,channel]);
 return readLeased(result.rows[0]);
}
async function acknowledge(db,{id,token}={}){
 requireDb(db);
 const res=await db.query(`
  UPDATE public.notification_outbox SET
   status='delivered',delivered_at=statement_timestamp(),
   lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp(),
   last_error_code=NULL
  WHERE id=$1::bigint AND lease_token=$2::uuid AND status='leased'
    AND lease_until>statement_timestamp()
    AND expires_at>statement_timestamp()
  RETURNING id::text
 `,[deliveryId(id),leaseToken(token)]);
 return res.rowCount===1;
}
async function reject(db,{id,token,errorCode,retryAfterSeconds=0}={}){
 requireDb(db);
 if(!ERROR_CODES.has(errorCode))throw Error('Invalid delivery error');
 if(!Number.isSafeInteger(retryAfterSeconds)||retryAfterSeconds<0||
    (retryAfterSeconds>0&&errorCode!=='RATE_LIMITED'))
  throw Error('Invalid retry delay');
 const delay=retryAfterSeconds;
 const permanent=PERMANENT.has(errorCode);
 const res=await db.query(`
  UPDATE public.notification_outbox SET
   status=CASE
    WHEN expires_at<=statement_timestamp() THEN 'expired'
    WHEN $3::boolean OR (channel='email' AND $4 IN ('UNKNOWN_OUTCOME','TRANSPORT_TIMEOUT')) OR attempt_count>=12 THEN 'dead'
    ELSE 'queued' END,
   next_attempt_at=CASE
    WHEN expires_at<=statement_timestamp() OR $3::boolean OR (channel='email' AND $4 IN ('UNKNOWN_OUTCOME','TRANSPORT_TIMEOUT'))
         OR attempt_count>=12 THEN next_attempt_at
    ELSE statement_timestamp()+make_interval(secs =>
       LEAST(GREATEST(0,EXTRACT(EPOCH FROM (expires_at-statement_timestamp())))::double precision,
       GREATEST($5::double precision,
       LEAST(3600.0,30.0*power(2.0,(attempt_count-1)::double precision))))) END,
   lease_token=NULL,lease_until=NULL,last_error_code=$4,
   updated_at=statement_timestamp()
  WHERE id=$1::bigint AND lease_token=$2::uuid AND status='leased'
    AND lease_until>statement_timestamp()
  RETURNING id::text,status,next_attempt_at
 `,[deliveryId(id),leaseToken(token),permanent,errorCode,delay]);
 return res.rows[0]??null;
}
// Reconcile bounded number of old/expired jobs. Does not delete records.
async function sweep(db){
 requireDb(db);
 const res=await db.query(`
  WITH selected AS (
   SELECT id FROM public.notification_outbox
   WHERE
    ((status='queued' OR status='leased')
      AND expires_at<=statement_timestamp())
    OR (status='leased' AND lease_until<=statement_timestamp()
      AND (channel='email' OR attempt_count>=12))
   ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notification_outbox o SET
   status=CASE WHEN o.expires_at<=statement_timestamp()
     THEN 'expired' ELSE 'dead' END,
   last_error_code=CASE WHEN o.channel='email' AND o.status='leased' THEN 'UNKNOWN_OUTCOME' ELSE o.last_error_code END,
   lease_token=NULL,lease_until=NULL,updated_at=statement_timestamp()
  FROM selected s WHERE o.id=s.id RETURNING o.id::text
 `);
 return res.rowCount;
}

// Local budget denial occurs before provider I/O. Undo only the current
// claim's attempt increment, fenced by the live token. No retry refund
// for network requests or ambiguous outcomes.
async function deferLocal(db,{id:jobId,token,retryAfterSeconds}={}){
 deliveryId(jobId);leaseToken(token);
 if(!Number.isSafeInteger(retryAfterSeconds)||retryAfterSeconds<1||retryAfterSeconds>2147483647)throw Error('Invalid local delay');
 const result=await db.query(`
  UPDATE public.notification_outbox SET status=CASE WHEN expires_at<=statement_timestamp() THEN 'expired' ELSE 'queued' END,
   attempt_count=attempt_count-1,lease_token=NULL,lease_until=NULL,
   next_attempt_at=LEAST(expires_at,statement_timestamp()+make_interval(secs=>$3::double precision)),
   updated_at=statement_timestamp()
  WHERE id=$1::bigint AND status='leased' AND lease_token=$2::uuid
   AND lease_until>statement_timestamp() AND attempt_count>0
  RETURNING status
 `,[jobId,token,retryAfterSeconds]);
 return result.rows[0]??null;
}
module.exports={deferLocal,insertIntent,claimNext,acknowledge,reject,sweep,LEASE_SECONDS};
