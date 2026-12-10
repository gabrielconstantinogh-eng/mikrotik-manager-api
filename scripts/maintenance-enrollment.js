// Root-owned key writer; all OpenSSH probes run in a separate unprivileged service.
// Dedicated local peer-mapped database role. Not a network-facing service.
const fs=require('node:fs');const path=require('node:path');
const {execFile}=require('node:child_process');const {promisify}=require('node:util');
const {Client}=require('pg');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {createWireguardAdapter}=require('../src/modules/wireguard/wireguardAdapter');
const {validateId}=require('../src/modules/provisioning/provisioningValidation');
const {publicKey,fingerprint}=require('../src/modules/maintenance/enrollmentContract');
const {assertNamespace}=require('../src/modules/maintenance/maintenanceSsh');
const {callProbe:sendProbe}=require('../src/modules/maintenance/enrollmentProbeProtocol');
const {runOnce}=require('../src/modules/maintenance/enrollmentWorker');
const {runKeyGc,removeFiles}=require('../src/modules/maintenance/maintenanceKeyGc');
const exec=promisify(execFile);
const {deploymentProfile}=require('../src/config/deploymentProfile');
const env={PATH:'/usr/bin:/bin',HOME:'/nonexistent',LC_ALL:'C'};
function directory(p){
 if(!path.isAbsolute(p)||path.normalize(p)!==p||!/^\/[A-Za-z0-9_./-]+$/.test(p)||p==='/')throw Error('PATH');
 for(let a=p;;a=path.dirname(a)){const s=fs.lstatSync(a);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==0||(s.mode&0o022)!==0)throw Error('DIRECTORY');if(a==='/')break;}
}
function file(p){const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.uid!==0||s.nlink!==1||(s.mode&0o777)!==0o440||s.size<1||s.size>16384)throw Error('FILE');return fs.readFileSync(p,'utf8');}
function exists(p){try{fs.lstatSync(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
async function main(){
 if(process.env.MKM_ENROLLMENT_ENABLED!=='1'||process.getuid()!==0||process.argv.length!==2)throw Error('DISABLED');
 const explicit=process.env.MKM_DEPLOYMENT_PROFILE;
 const profile=deploymentProfile(explicit ?? 'lab');
 if(explicit===undefined&&process.env.MKM_ENROLLMENT_DB_NAME==='mikrotik_manager')throw Error('PROFILE_REQUIRED');
 assertNamespace(undefined,profile.name);
 const callProbe=input=>sendProbe(input,{profile:profile.name});
 const root=process.env.MKM_ENROLLMENT_KEY_DIRECTORY;
 if(profile.name==='primary'&&root!==profile.maintenanceKeys)throw Error('PATH');
 directory(root);
 const gid=Number((await exec('/usr/bin/id',['-g',profile.maintenanceRole],{env,timeout:3000})).stdout.trim());
 if(!Number.isInteger(gid)||gid<1)throw Error('ACCOUNT');
 const generate=args=>exec('/usr/bin/ssh-keygen',args,{env,timeout:15000,maxBuffer:16384});
 const target=id=>{validateId(id);return path.join(root,id);};
 function owned(dir,id){directory(dir);if(file(path.join(dir,'auto-enrollment')).trim()!==id)throw Error('OWNER');}
 function write(p,data){fs.writeFileSync(p,data,{flag:'wx',mode:0o400});fs.chownSync(p,0,gid);fs.chmodSync(p,0o440);}
 async function ensureKey(id,mayCreate){
  const dir=target(id);
  if(!exists(dir)){
   if(!mayCreate)throw Error('KEY_MISSING');
   const tmp=fs.mkdtempSync(path.join(root,'.enrollment-'));
   try{
    await generate(['-q','-t','ed25519','-N','','-C','mkm-'+id,'-f',path.join(tmp,'id_ed25519')]);
    const p=path.join(tmp,'id_ed25519');fs.chownSync(p,0,gid);fs.chmodSync(p,0o440);
    fs.unlinkSync(p+'.pub');write(path.join(tmp,'auto-enrollment'),id+'\n');
    fs.chownSync(tmp,0,gid);fs.chmodSync(tmp,0o750);fs.renameSync(tmp,dir);
   }finally{if(exists(tmp))fs.rmSync(tmp,{recursive:true,force:true});}
  }
  owned(dir,id);const p=path.join(dir,'id_ed25519');
  // Validate metadata without reading private contents into JavaScript.
  const st=fs.lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.uid!==0||st.gid!==gid||st.nlink!==1||(st.mode&0o777)!==0o440||st.size<1||st.size>16384)throw Error('PRIVATE_KEY');
  return publicKey(await callProbe({op:'derive',id}));
 }
 async function probe(job){
  const dir=target(job.id);owned(dir,job.id);const kh=path.join(dir,'known_hosts');
  // First trust derives from the exact authenticated WireGuard route, not the public Internet.
  // Pin before authentication. A retry cannot replace an existing pin.
  if(!exists(kh)){
   const line=await callProbe({op:'scan',id:job.id,host:job.host});
   if(typeof line!=='string'||/[\r\n]/.test(line))throw Error('HOST_KEY');
   fingerprint(line,job.host);write(kh,line+'\n');
  }
  const pin=fingerprint(file(kh),job.host);
  const identity=await callProbe({op:'probe',id:job.id,host:job.host,pin});
  if(typeof identity!=='string'||!/^[^\x00-\x1f\x7f]{1,255}$/.test(identity)||!identity.trim())throw Error('IDENTITY');
  return {pin,identity};
 }
 const wg=createWireguardAdapter({name:profile.hub,profile:explicit,hubPublicKey:process.env.MKM_ENROLLMENT_HUB_PUBLIC_KEY});
 const client=new Client({...agentDatabaseConfig({MKM_DEPLOYMENT_PROFILE:explicit,WIREGUARD_AGENT_DB_SOCKET:'/run/postgresql',WIREGUARD_AGENT_DB_NAME:process.env.MKM_ENROLLMENT_DB_NAME,WIREGUARD_AGENT_DB_PORT:process.env.MKM_ENROLLMENT_DB_PORT}),user:profile.enrollmentRole,statement_timeout:8000});
 await client.connect();try{
  const status=await runOnce(client,{profile:profile.name,inspect:wg.inspect,ensureKey,probe,onRetry:e=>console.error(JSON.stringify({event:'enrollment_retry',...e}))});
  console.log(JSON.stringify({status}));
  if(status==='idle'&&process.env.MKM_ENROLLMENT_GC_ENABLED==='1'){
   const gc=await runKeyGc(client,{profile:profile.name,inspect:wg.inspect,remove:job=>removeFiles(root,job,{profile:profile.name,gid,derive:id=>callProbe({op:'derive',id}),fingerprint}),onDeferred:e=>console.error(JSON.stringify({event:'maintenance_key_gc_deferred',...e}))});
   console.log(JSON.stringify({keyGc:gc}));
  }
 }finally{await client.end();}
}
main().catch(()=>{console.error('MAINTENANCE_ENROLLMENT_FAILED');process.exitCode=1;});
