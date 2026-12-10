// Central one-step worker; only fixed commands, no CA private key or REST credentials.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomBytes,createHash,X509Certificate}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {validateId}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');
const {canonicalCsr,fingerprint}=require('../certificates/certificateSigner');
const {loadSshFiles,buildIdentityArgs,assertNamespace}=require('./maintenanceSsh');
const {parseCsr,marker}=require('./maintenanceCertificateProbe');
const execute=promisify(execFile);
const {deploymentProfile}=require('../../config/deploymentProfile');
const TARGET='SELECT public.mkm_maintenance_target($1::bigint) AS result';
const BRIDGE='SELECT public.mkm_maintenance_renewal($1::bigint,$2::bigint,$3::text,$4::text) AS result';
const fp=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const env={PATH:'/usr/bin:/bin',HOME:'/nonexistent',LC_ALL:'C'};
const fail=code=>{throw Error(code);};
function digest(pem){return createHash('sha256').update(canonicalCsr(pem).der).digest('hex');}
function validateJob(v){
 if(!v||typeof v!=='object'||!['idle','csr_required','pending','rejected','certificate_ready','csr_conflict'].includes(v.status))fail('INVALID_RENEWAL_JOB');
 if(['idle','csr_conflict'].includes(v.status))return v;
 validateId(v.id);if(!fp(v.previous_fingerprint))fail('INVALID_RENEWAL_JOB');
 if(v.status!=='csr_required'&&!fp(v.csr_hash))fail('INVALID_RENEWAL_JOB');
 if(v.status==='certificate_ready'&&(!fp(v.fingerprint)||v.fingerprint===v.previous_fingerprint||typeof v.certificate!=='string'))fail('INVALID_RENEWAL_JOB');
 return v;
}
function validateLeaf(p,ca){
 if(typeof p.certificate!=='string'||p.certificate.length>8192||!/^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n?$/.test(p.certificate))fail('INVALID_RENEWAL_LEAF');
 const c=new X509Certificate(p.certificate);
 if(c.ca||fingerprint(c)!==p.fingerprint||!c.checkIP(p.host)||!c.checkIssued(ca)||!c.verify(ca.publicKey)||Date.parse(c.validFrom)>Date.now()||Date.parse(c.validTo)<=Date.now())fail('INVALID_RENEWAL_LEAF');
}
function buildCommand(op,p){
 validateId(p.id);validateId(p.job);address(p.host,p.profile ?? 'lab');
 if(!fp(p.old)||! /^[a-f0-9]{64}$/.test(p.pass))fail('INVALID_RENEWAL_PARAMS');
 const n=`mkm-renewal-${p.id}-${p.job}`,t=n+'-request';
 // Fixed global request names are used only during creation. Store per-job files in flash if present.
 const vars=`:local mkPrefix ""; :if ([:len [/file find where name="flash" and type="directory"]] = 1) do={ :set mkPrefix "flash/"; }; :local mkC ($mkPrefix . "${n}.csr"); :local mkK ($mkPrefix . "${n}.key"); :local mkL ($mkPrefix . "${n}.crt");`;
 const guard=`:if (([/ip service get www-ssl disabled] = true) || ([/ip service get www-ssl port] != 8443) || ([/ip service get www disabled] = false)) do={ :error "MKM_REST_PROFILE"; }; :if ([:len [/ip address find where interface="wg-mkm" and address="${p.host}/32" and disabled=no]] != 1) do={ :error "MKM_ADDRESS"; }; :local mkActive [/ip service get www-ssl certificate]; :local mkActiveId [/certificate find where name=$mkActive and private-key=yes]; :if ([:len $mkActiveId] != 1) do={ :error "MKM_ACTIVE"; }; :local mkOld [/certificate get $mkActiveId fingerprint];`;
 const oldGuard=`:if ($mkOld != "${p.old}") do={ :error "MKM_ACTIVE_CHANGED"; };`;
 const prepared=`:if (([:len [/file find where name=$mkC]] != 1) || ([:len [/file find where name=$mkK]] != 1) || ([:len [/certificate find where name="${t}"]] != 1) || ([:len [/file find where name="certificate-request.pem" or name="certificate-request_key.pem"]] != 0)) do={ :error "MKM_PREPARED_MISSING"; }; :local mkCsr [/file get [find where name=$mkC] contents]; :if (([:len $mkCsr] < 100) || ([:len $mkCsr] > 8192)) do={ :error "MKM_CSR_FAILED"; }; :put "MKM_CSR_BEGIN"; :put $mkCsr; :put "MKM_CSR_END";`;
 if(op==='read')return `{ ${guard} ${oldGuard} ${vars} ${prepared} }`;
 if(op==='generate')return `{ ${guard} ${oldGuard} ${vars} :if ([:len [/file find where name=$mkC or name=$mkK or name=$mkL or name="certificate-request.pem" or name="certificate-request_key.pem"]] != 0) do={ :error "MKM_FILES_EXIST"; }; :if ([:len [/certificate find where name="${n}" or name="${t}"]] != 0) do={ :error "MKM_CERT_EXISTS"; }; /certificate add name="${t}" common-name="${p.host}" subject-alt-name=IP:${p.host} key-size=2048 key-usage=digital-signature,key-encipherment,tls-server; /certificate create-certificate-request template="${t}" key-passphrase="${p.pass}"; :local mkPublic [/file get [find where name="certificate-request.pem"] contents]; :local mkEncrypted [/file get [find where name="certificate-request_key.pem"] contents]; :if (([:len $mkPublic] < 100) || ([:len $mkPublic] > 8192) || ([:len $mkEncrypted] < 100) || ([:len $mkEncrypted] > 8192)) do={ :error "MKM_CSR_FAILED"; }; /file add name=$mkC type=file contents=$mkPublic; /file add name=$mkK type=file contents=$mkEncrypted; :if (([/file get [find where name=$mkC] contents] != $mkPublic) || ([/file get [find where name=$mkK] contents] != $mkEncrypted)) do={ :error "MKM_COPY_FAILED"; }; /file remove [find where name="certificate-request.pem"]; /file remove [find where name="certificate-request_key.pem"]; ${prepared} }`;
 if(!fp(p.fingerprint)||p.fingerprint===p.old)fail('INVALID_RENEWAL_PARAMS');
 const candidate=`[/certificate find where name="${n}" and fingerprint="${p.fingerprint}" and private-key=yes and trusted=no]`;
 const currentGuard=`:if (($mkOld != "${p.old}") && (($mkOld != "${p.fingerprint}") || ($mkActive != "${n}"))) do={ :error "MKM_ACTIVE_CHANGED"; };`;
 if(op==='import'){
  if(typeof p.certificate!=='string'||p.certificate.length>8192||!/^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n?$/.test(p.certificate))fail('INVALID_RENEWAL_LEAF');
  const pem=p.certificate.replaceAll('\n','\\n');
  return `{ ${guard} ${currentGuard} ${vars} :if ([:len ${candidate}] != 1) do={ ${oldGuard} :if ([:len [/file find where name=$mkK]] != 1) do={ :error "MKM_KEY_MISSING"; }; :if ([:len [/certificate find where name="${n}"]] = 0) do={ :if ([:len [/certificate find where fingerprint="${p.fingerprint}"]] != 0) do={ :error "MKM_CERT_EXISTS"; }; :if ([:len [/file find where name=$mkL]] = 0) do={ /file add name=$mkL type=file contents="${pem}"; }; :if ([/file get [find where name=$mkL] contents] != "${pem}") do={ :error "MKM_LEAF_CHANGED"; }; /certificate import file-name=$mkL name="${n}" trusted=no; }; :if ([:len [/certificate find where name="${n}" and fingerprint="${p.fingerprint}" and trusted=no]] != 1) do={ :error "MKM_CERT_CHANGED"; }; /certificate import file-name=$mkK passphrase="${p.pass}"; }; :if ([:len ${candidate}] != 1) do={ :error "MKM_IMPORT_FAILED"; }; :if ([/ip service get www-ssl certificate] != $mkActive) do={ :error "MKM_ACTIVE_CHANGED"; }; :local mkFiles [/file find where name=$mkC or name=$mkK or name=$mkL]; :if ([:len $mkFiles] > 0) do={ /file remove $mkFiles; }; :local mkTemplate [/certificate find where name="${t}"]; :if ([:len $mkTemplate] = 1) do={ /certificate remove $mkTemplate; }; :put "MKM_CANDIDATE_OK"; }`;
 }
 if(op==='switch')return `{ ${guard} ${currentGuard} :if ([:len ${candidate}] != 1) do={ :error "MKM_CANDIDATE_MISSING"; }; :if ($mkOld = "${p.old}") do={ :if ([/ip service get www-ssl certificate] != $mkActive) do={ :error "MKM_ACTIVE_CHANGED"; }; /ip service set www-ssl certificate="${n}"; }; :if ([/ip service get www-ssl certificate] != "${n}") do={ :error "MKM_SWITCH_FAILED"; }; :put "MKM_SWITCH_OK"; }`;
 fail('INVALID_RENEWAL_OPERATION');
}
function journalStore(root){
 if(typeof root!=='string'||!path.isAbsolute(root)||path.normalize(root)!==root||root==='/')fail('INVALID_JOURNAL_DIR');
 const s=fs.lstatSync(root);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)!==0)fail('INVALID_JOURNAL_DIR');
 function file(id,job){validateId(id);validateId(job);return path.join(root,`${id}-${job}.json`);}
 function read(id,job){const f=file(id,job);let fd;try{fd=fs.openSync(f,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  try{const st=fs.fstatSync(fd);if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o077)!==0||st.size>16384)fail('INVALID_JOURNAL');return JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}}
 function save(id,job,value,initial=false){const f=file(id,job),tmp=f+'.'+randomBytes(8).toString('hex');let fd;
  try{fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
   if(initial){fs.linkSync(tmp,f);fs.unlinkSync(tmp);}else fs.renameSync(tmp,f);
   const d=fs.openSync(root,'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}
  }finally{if(fd!==undefined)fs.closeSync(fd);fs.rmSync(tmp,{force:true});}}
 return {read,save};
}
function createMaintenanceRenewal(pool,{enabled=false,switchEnabled=false,keyDirectory,stateDirectory,ca,profile='lab',checkNamespace=()=>assertNamespace(undefined,profile),loadFiles=loadSshFiles,run=execute,store}={}){
 async function step(id){
  if(enabled!==true)return {status:'disabled'};
  if(profile==='primary'&&(keyDirectory!==deploymentProfile(profile).maintenanceKeys||stateDirectory!==deploymentProfile(profile).maintenanceState))fail('INVALID_MAINTENANCE_PATH');
  validateId(id);checkNamespace();
  const target=async()=> (await pool.query(TARGET,[id])).rows[0]?.result;
  const first=await target();if(!first)return {status:'denied'};
  if(first.reservation_id!==id||!/^SHA256:[A-Za-z0-9+/]{43}$/.test(first.host_fingerprint))fail('INVALID_TARGET');
  validateId(first.equipment_id);address(first.host,profile);
  const bridge=async(job=null,csr=null)=>validateJob((await pool.query(BRIDGE,[id,job,csr,csr===null?null:digest(csr)])).rows[0]?.result);
  let v=await bridge();if(['idle','rejected'].includes(v.status))return {status:v.status,...(v.id?{renewalId:v.id}:{})};
  if(v.status==='csr_conflict')fail('CSR_CONFLICT');
  const job=v.id,old=v.previous_fingerprint,files=loadFiles(keyDirectory,id,first.host,first.host_fingerprint,profile);
  const journal=store??journalStore(stateDirectory);
  let local=journal.read(id,job);
  const binding={id,job,host:first.host,pin:first.host_fingerprint,old};
  if(!local){if(v.status!=='csr_required')fail('RENEWAL_JOURNAL_MISSING');local={...binding,pass:randomBytes(32).toString('hex'),phase:'new'};journal.save(id,job,local,true);}
  if(Object.keys(binding).some(k=>binding[k]!==local[k])||! /^[a-f0-9]{64}$/.test(local.pass)||!['new','generating','prepared'].includes(local.phase))fail('INVALID_JOURNAL');
  if(local.phase==='prepared'&&(typeof local.csr!=='string'||digest(local.csr)!==local.hash))fail('INVALID_JOURNAL');
  async function call(op,expected){
   const current=await target();if(!current||['reservation_id','equipment_id','host','host_fingerprint'].some(k=>first[k]!==current[k]))fail('TARGET_CHANGED');
   const fresh=await bridge(job);if(fresh.id!==job||fresh.previous_fingerprint!==old||fresh.status!==expected.status||fresh.csr_hash!==expected.csr_hash||fresh.fingerprint!==expected.fingerprint)fail('JOB_CHANGED');
   const command=buildCommand(op,{...binding,profile,pass:local.pass,certificate:expected.certificate,fingerprint:expected.fingerprint});
   if(/[\r\n%]/.test(command))fail('INVALID_COMMAND');
   const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mkm-renew-ssh-'));
   try{const config=path.join(dir,'ssh_config');fs.writeFileSync(config,'Host *\n    RemoteCommand '+command+'\n',{mode:0o600});const args=buildIdentityArgs(first.host,files,profile);args[1]=config;args.pop();
    return (await run('/usr/bin/ssh',args,{timeout:45000,maxBuffer:32768,encoding:'utf8',env})).stdout;
   }catch{fail('RENEWAL_SSH_FAILED');}finally{fs.rmSync(dir,{recursive:true,force:true});}
  }
  if(v.status==='csr_required'){
   if(local.phase!=='prepared'){
    const op=local.phase==='new'?'generate':'read';local.phase='generating';journal.save(id,job,local);
    const csr=parseCsr(await call(op,v));local={...local,phase:'prepared',csr,hash:digest(csr)};journal.save(id,job,local);
   }
   const submitted=await bridge(job,local.csr);
   if(submitted.id!==job||submitted.previous_fingerprint!==old||submitted.csr_hash!==local.hash||!['pending','certificate_ready','rejected'].includes(submitted.status))fail('CSR_SUBMISSION_FAILED');
   return {status:submitted.status,renewalId:job};
  }
  if(local.phase!=='prepared'||local.hash!==v.csr_hash)fail('CSR_JOURNAL_MISMATCH');
  if(v.status==='pending')return {status:'pending',renewalId:job};
  if(v.status!=='certificate_ready')fail('INVALID_RENEWAL_JOB');
  validateLeaf({host:first.host,certificate:v.certificate,fingerprint:v.fingerprint},ca);
  marker(await call('import',v),'MKM_CANDIDATE_OK');
  if(switchEnabled!==true)return {status:'staged',renewalId:job};
  marker(await call('switch',v),'MKM_SWITCH_OK');
  return {status:'awaiting_confirmation',renewalId:job};
 }
 return {step};
}
module.exports={createMaintenanceRenewal,buildCommand,journalStore,validateLeaf,digest};
