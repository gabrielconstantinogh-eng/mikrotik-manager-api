const fs=require('node:fs');
const path=require('node:path');
const {profileAddress,deploymentProfile}=require('../../config/deploymentProfile');
const MAX=9223372036854775807n;
function fail(code){throw Error(code);}
function validate(job,profile='lab'){
 try{profileAddress(profile,job?.host);}catch{fail('INVALID_GC_TARGET');}
 if(!job||typeof job.id!=='string'||!/^[1-9][0-9]{0,18}$/.test(job.id)||BigInt(job.id)>MAX||typeof job.wg_key!=='string'||! /^[A-Za-z0-9+/]{43}=$/.test(job.wg_key)||Buffer.from(job.wg_key,'base64').toString('base64')!==job.wg_key||Buffer.from(job.wg_key,'base64').every(x=>x===0)||typeof job.automatic!=='boolean'||(job.public_key!==null&&(typeof job.public_key!=='string'||!/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(job.public_key)))||(job.pin!==null&&(typeof job.pin!=='string'||!/^SHA256:[A-Za-z0-9+/]{43}$/.test(job.pin)))||(!job.automatic&&!job.pin))fail('INVALID_GC_TARGET');
 return job;
}
function stat(p){try{return fs.lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function trustedDirectory(p){
 if(!path.isAbsolute(p)||path.normalize(p)!==p||!/^\/[A-Za-z0-9_./-]+$/.test(p)||p==='/')fail('GC_PATH');
 for(let d=p;;d=path.dirname(d)){const s=fs.lstatSync(d);if(!s.isDirectory()||s.uid!==0||(s.mode&0o022)!==0)fail('GC_DIRECTORY');if(d==='/')break;}
}
function syncDir(p){const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
const NAMES=['id_ed25519','known_hosts','auto-enrollment'];
// Only root can mutate the tree. No recursive removal, no symlink following,
// no arbitrary path from SQL. Quarantine rename precedes unlink, so a crash
// can resume after checking the remaining files without requiring a lost pin.
function filesIn(dir,gid){
 trustedDirectory(dir);const d=fs.lstatSync(dir);if(d.gid!==gid||![0o750,0o700].includes(d.mode&0o777))fail('GC_DIRECTORY_MODE');
 const names=fs.readdirSync(dir);if(names.some(n=>!NAMES.includes(n)))fail('GC_UNKNOWN_FILE');
 for(const n of names){const s=fs.lstatSync(path.join(dir,n));if(!s.isFile()||s.uid!==0||s.gid!==gid||s.nlink!==1||s.size<1||s.size>16384||![0o400,0o440].includes(s.mode&0o777))fail('GC_FILE_METADATA');}
 return names;
}
async function removeFiles(root,job,{gid,derive,fingerprint,profile='lab'}){
 validate(job,profile);if(profile==='primary'&&root!==deploymentProfile(profile).maintenanceKeys)fail('GC_PATH');if(!Number.isInteger(gid)||gid<1)fail('GC_GROUP');trustedDirectory(root);
 const dir=path.join(root,job.id),quarantine=path.join(root,'.retired-'+job.id);
 const live=stat(dir),staged=stat(quarantine);
 if(live&&staged)fail('GC_DUPLICATE_DIRECTORY');
 if(!live&&!staged)return 'absent';
 if(live){
  const names=filesIn(dir,gid);
  if(!names.includes('id_ed25519'))fail('GC_KEY_MISSING');
  if(job.automatic){if(!names.includes('auto-enrollment')||fs.readFileSync(path.join(dir,'auto-enrollment'),'utf8')!==job.id+'\n')fail('GC_OWNER');}
  else if(names.includes('auto-enrollment'))fail('GC_OWNER');
  if(job.pin){if(!names.includes('known_hosts')||fingerprint(fs.readFileSync(path.join(dir,'known_hosts'),'utf8'),job.host)!==job.pin)fail('GC_PIN');}
  // For a key published by this application, independently match its public half.
  if(job.public_key!==null&&await derive(job.id)!==job.public_key)fail('GC_PUBLIC_KEY');
  fs.renameSync(dir,quarantine);syncDir(root);
 }
 const names=filesIn(quarantine,gid);
 if(names.includes('id_ed25519')&&((job.automatic&&!names.includes('auto-enrollment'))||(!job.automatic&&!names.includes('known_hosts'))))fail('GC_OWNER');
 // Root-owned reserved quarantine names are written only by this routine.
 // Validate any still-present ownership metadata before resuming.
 if(names.includes('auto-enrollment')&&(!job.automatic||fs.readFileSync(path.join(quarantine,'auto-enrollment'),'utf8')!==job.id+'\n'))fail('GC_OWNER');
 if(job.pin&&names.includes('known_hosts')&&fingerprint(fs.readFileSync(path.join(quarantine,'known_hosts'),'utf8'),job.host)!==job.pin)fail('GC_PIN');
 for(const n of NAMES){if(names.includes(n))fs.unlinkSync(path.join(quarantine,n));}
 syncDir(quarantine);fs.rmdirSync(quarantine);syncDir(root);return 'removed';
}
async function runKeyGc(client,{inspect,remove,profile='lab',onDeferred=()=>{}}){
 await client.query('BEGIN');
 try{
  if((await client.query('SELECT pg_try_advisory_xact_lock(704007::bigint) AS acquired')).rows[0]?.acquired!==true){await client.query('ROLLBACK');return 'busy';}
  const job=(await client.query('SELECT public.mkm_key_gc_next() AS target')).rows[0]?.target;
  if(!job){await client.query('COMMIT');return 'idle';}
  validate(job,profile);
  await client.query('SELECT pg_advisory_xact_lock(704008,hashtext($1::text))',[job.id]);
  const current=(await client.query('SELECT public.mkm_key_gc_target($1::bigint) AS target',[job.id])).rows[0]?.target;
  if(!current||Object.keys(job).some(k=>job[k]!==current[k])){await client.query('ROLLBACK');return 'changed';}
  let status;
  try{const peers=await inspect();if(!(peers instanceof Map)||peers.has(job.wg_key))fail('GC_PEER_PRESENT_OR_UNKNOWN');status=await remove(job);if(!['removed','absent'].includes(status))fail('GC_RESULT');}
  catch(e){status='deferred';const code=/^GC_[A-Z_]+$/.test(e?.message||'')?e.message:'GC_OPERATION_FAILED';onDeferred({id:job.id,code});}
  const result=(await client.query('SELECT public.mkm_key_gc_record($1::bigint,$2::text) AS result',[job.id,status])).rows[0]?.result;
  if(result!==status)fail('GC_RECORD');await client.query('COMMIT');return status;
 }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}
}
module.exports={removeFiles,runKeyGc};
