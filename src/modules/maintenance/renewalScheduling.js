const fs=require('node:fs');
const path=require('node:path');
const {validateId}=require('../provisioning/provisioningValidation');
const {journalStore,digest}=require('./maintenanceRenewal');
const JOBS='SELECT * FROM public.mkm_renewal_verification_jobs($1::bigint)';
const CONFIRMED='SELECT public.mkm_maintenance_confirmed($1::bigint,$2::bigint) AS result';
async function verifyDue(client,id,{enabled=false,createConfirmation}={}){
 if(enabled!==true)return {status:'disabled'};
 validateId(id);
 const {rows}=await client.query(JOBS,[id]);
 if(!Array.isArray(rows)||rows.length>1)throw Error('AMBIGUOUS_VERIFICATION_JOBS');
 if(!rows.length)return {status:'idle'};
 const job=validateId(rows[0].renewal_id);
 const result=await createConfirmation(client,{enabled:true}).confirm(id,job);
 if(!['confirmed','already_confirmed','not_ready','verification_failed','ineligible'].includes(result?.status))throw Error('INVALID_VERIFICATION_RESULT');
 return {status:result.status,renewalId:job};
}
// Caller holds the SAME per-reservation flock as the renewal worker.
// Unlink, not secure erasure; filesystem snapshots/backups require separate retention.
async function cleanConfirmed(pool,id,root){
 validateId(id);
 const journal=journalStore(root);
 const names=fs.readdirSync(root).filter(n=>n.startsWith(id+'-')&&n.endsWith('.json'));
 if(names.length>256)throw Error('TOO_MANY_JOURNALS');
 let removed=0;
 for(const name of names){
  const match=new RegExp('^'+id+'-([1-9]\\d{0,18})\\.json$').exec(name);
  if(!match)continue;
  const job=validateId(match[1]);
  const result=(await pool.query(CONFIRMED,[id,job])).rows[0]?.result;
  if(!result)continue;
  const local=journal.read(id,job);
  if(!local)continue;
  if(local.phase!=='prepared'||result.id!==id||result.job!==job||local.id!==id||local.job!==job||
    ['host','old','hash'].some(k=>local[k]!==result[k])||digest(local.csr)!==result.hash)throw Error('CONFIRMED_JOURNAL_MISMATCH');
  fs.unlinkSync(path.join(root,name));removed++;
 }
 if(removed){const d=fs.openSync(root,'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}}
 return removed;
}
module.exports={verifyDue,cleanConfirmed};
