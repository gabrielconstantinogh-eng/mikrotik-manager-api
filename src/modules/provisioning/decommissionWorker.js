const {id,key,host,assertAbsent}=require('./lifecycleOperator');
async function runOnce(client,{inspect,now=Date.now,profile='lab'}) {
 await client.query('BEGIN');
 try {
  if((await client.query('SELECT pg_try_advisory_xact_lock(704007::bigint) AS acquired')).rows[0]?.acquired!==true){await client.query('ROLLBACK');return 'busy';}
  const job=(await client.query('SELECT public.mkm_decommission_next() AS job')).rows[0]?.job;
  if(!job){await client.query('COMMIT');return 'idle';}
  id(job.id);key(job.public_key);host(job.host,profile);
  let checked=null;
  if(job.status==='isolating'){
   const started=now();
   try{const evidence=await inspect();assertAbsent(evidence,job.public_key,job.host,profile);if(now()-started>=0&&now()-started<25000)checked=new Date(started).toISOString();}
   catch{/* Fail closed: no attestation, no finalization or purge. */}
  }else if(job.status!=='pending')throw Error('INVALID_JOB');
  const result=(await client.query('SELECT public.mkm_decommission_step($1::bigint,$2::timestamptz) AS result',[job.id,checked])).rows[0]?.result;
  if(!['busy','denied','waiting','isolating','archived','purged'].includes(result))throw Error('INVALID_STEP');
  await client.query('COMMIT');return result;
 }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}
}
module.exports={runOnce};
