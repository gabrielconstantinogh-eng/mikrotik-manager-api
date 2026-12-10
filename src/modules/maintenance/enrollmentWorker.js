const {validateId,validatePublicKey}=require('../provisioning/provisioningValidation');
const {address,overlaps}=require('../wireguard/wireguardAdapter');
const {publicKey,assertPeer}=require('./enrollmentContract');
async function runOnce(client,{inspect,ensureKey,probe,profile='lab',now=Date.now,onRetry=()=>{}}){
 await client.query('BEGIN');
 let job; let stage='candidate';
 try {
  const lock=(await client.query('SELECT pg_try_advisory_xact_lock(704007::bigint) AS acquired')).rows[0];
  if(lock?.acquired!==true){await client.query('ROLLBACK');return 'busy';}
  job=(await client.query('SELECT public.mkm_enrollment_next() AS target')).rows[0]?.target;
  if(!job){await client.query('COMMIT');return 'idle';}
  validateId(job.id);validatePublicKey(job.wg_key);address(job.host,profile);
  await client.query('SELECT pg_advisory_xact_lock(704008,hashtext($1::text))',[job.id]);
  const current=(await client.query('SELECT public.mkm_enrollment_target($1::bigint) AS target',[job.id])).rows[0]?.target;
  if(!current||['id','host','wg_key','public_key','phase','identity'].some(k=>job[k]!==current[k])){await client.query('ROLLBACK');return 'changed';}
  stage='wireguard';
  assertPeer(await inspect(),job.wg_key,job.host,overlaps);
  stage='key';
  const key=publicKey(await ensureKey(job.id,job.phase==='key'));
  let result;
  if(job.phase==='key'&&job.public_key===null){
   stage='publish';
   result=(await client.query('SELECT public.mkm_enrollment_publish($1::bigint,$2::text) AS result',[job.id,key])).rows[0]?.result;
  }else if(job.phase==='verify'&&key===job.public_key&&typeof job.identity==='string'&&job.identity.length<=255){
   stage='ssh_probe';
   const proof=await probe(job);
   if(proof.identity!==job.identity||!/^SHA256:[A-Za-z0-9+/]{43}$/.test(proof.pin))throw Error('IDENTITY_MISMATCH');
   assertPeer(await inspect(),job.wg_key,job.host,overlaps);
   stage='finish';
   result=(await client.query('SELECT public.mkm_enrollment_finish($1::bigint,$2::text,$3::text,$4::text,$5::timestamptz) AS result',[job.id,key,proof.pin,proof.identity,new Date(now()).toISOString()])).rows[0]?.result;
  }else throw Error('KEY_MISMATCH');
  if(!['key_ready','ssh_enrolled'].includes(result))throw Error('ENROLLMENT_CHANGED');
  await client.query('COMMIT');return result;
 }catch(e){
  await client.query('ROLLBACK');
  if(!job?.id)throw e;
  validateId(job.id);
  await client.query('SELECT public.mkm_enrollment_retry($1::bigint)',[job.id]);
  const safe=new Set(['EPERM','EACCES','ENOENT','ETIMEDOUT','PRIVATE_KEY','KEY_MISSING','OWNER','DIRECTORY','FILE','PATH','INVALID_ENROLLMENT_KEY','UNVERIFIED_TUNNEL','KEY_MISMATCH','IDENTITY_MISMATCH','HOST_KEY','INVALID_HOST_KEY','IDENTITY','ENROLLMENT_CHANGED','WG_COMMAND_FAILED','HUB_IDENTITY_MISMATCH','INVALID_ALLOWED_IPS','INVALID_PEER_LIST','PROBE_INPUT','PROBE_SOCKET','PROBE_TIMEOUT','PROBE_REFUSED','PROBE_FRAME','PROBE_IO']);
  const code=safe.has(e?.code)?e.code:safe.has(e?.message)?e.message:typeof e?.code==='number'?'COMMAND_FAILED':typeof e?.code==='string'&&/^[0-9A-Z]{5}$/.test(e.code)?'DATABASE_ERROR':'UNKNOWN';
  try{onRetry({stage,code});}catch{}
  return 'retry';
 }
}
module.exports={runOnce};
