'use strict';
const STATES=new Set(['started','stopped','disabled','identity_mismatch','cycle_error','idle','delivered','queued','leased','dead','expired','lease_lost','completed','pending','skipped_empty','skipped_expired','scope_unavailable','unavailable','polled','busy','backoff','cancelled','not_due','duplicate']);
const MODES=new Set(['publisher','telegram','telegram-poll','email','digest','maintenance']);
const IMPORTANT=new Set(['started','stopped','disabled','identity_mismatch','cycle_error','dead','expired','lease_lost','backoff','scope_unavailable','unavailable']);
const COUNTERS=new Set(['processed','duplicates','verified','pending','skipped_expired','duplicate','unavailable','not_due','outboxReconciled','digestReconciled','expire-inbox','buckets','receipts','proofs','recurrence','ledger','snapshots','outbox','digests','inbox']);
// Journal only: no raw exceptions, IDs, SQL, destinations or provider bodies.
// Aggregate ordinary cycles for 60s; significant state transitions immediate.
function createWorkerReporter({mode,write=console.log,now=Date.now,intervalMs=60000}={}){
 if(!MODES.has(mode)||typeof write!=='function'||typeof now!=='function'||!Number.isSafeInteger(intervalMs)||intervalMs<1000)throw Error('Invalid reporter');
 let last=now(),counts=Object.create(null),totals=Object.create(null),previous=null;
 function emit(event,extra={}){
  write(JSON.stringify({component:'mkm-notifications',worker:mode,event,...extra}));
 }
 function flush(){
  if(!Object.keys(counts).length)return;
  emit('cycle_summary',{counts,totals});counts=Object.create(null);totals=Object.create(null);last=now();
 }
 function report(record){
  if(record?.worker!==mode||!STATES.has(record.status))throw Error('Invalid worker report');
  const status=record.status;
  counts[status]=(counts[status]??0)+1;
  const metrics=record.metrics;
  if(metrics&&typeof metrics==='object'){
   for(const k of COUNTERS){
    const n=metrics[k];
    if(Number.isSafeInteger(n)&&n>=0&&n<=10000)totals[k]=(totals[k]??0)+n;
   }
  }
  if(IMPORTANT.has(status)&&(status!==previous||status==='cycle_error'&&(record.failures===1||record.failures===5))){
   emit('state',{status,failures:Number.isSafeInteger(record.failures)&&record.failures>=0&&record.failures<=20?record.failures:0});
  }
  previous=status;
  if(now()-last>=intervalMs||status==='stopped')flush();
 }
 return Object.freeze({report,flush});
}
module.exports={createWorkerReporter};
