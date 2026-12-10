// Root-owned key writer; all remote SSH processes drop to mkm_maintenance.
// Dedicated local peer-mapped database role. Not a network-facing service.
const fs=require('node:fs');const path=require('node:path');
const {execFile}=require('node:child_process');const {promisify}=require('node:util');
const {Client}=require('pg');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {createWireguardAdapter}=require('../src/modules/wireguard/wireguardAdapter');
const {validateId}=require('../src/modules/provisioning/provisioningValidation');
const {publicKey,fingerprint}=require('../src/modules/maintenance/enrollmentContract');
const {buildIdentityArgs,loadSshFiles,assertNamespace}=require('../src/modules/maintenance/maintenanceSsh');
const {runOnce}=require('../src/modules/maintenance/enrollmentWorker');
const exec=promisify(execFile);
const env={PATH:'/usr/bin:/bin',HOME:'/nonexistent',LC_ALL:'C'};
function directory(p){
 if(!path.isAbsolute(p)||path.normalize(p)!==p||!/^\/[A-Za-z0-9_./-]+$/.test(p)||p==='/')throw Error('PATH');
 for(let a=p;;a=path.dirname(a)){const s=fs.lstatSync(a);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==0||(s.mode&0o022)!==0)throw Error('DIRECTORY');if(a==='/')break;}
}
function file(p){const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.uid!==0||s.nlink!==1||(s.mode&0o777)!==0o440||s.size<1||s.size>16384)throw Error('FILE');return fs.readFileSync(p,'utf8');}
function exists(p){try{fs.lstatSync(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
async function main(){
 if(process.env.MKM_ENROLLMENT_ENABLED!=='1'||process.getuid()!==0||process.argv.length!==2)throw Error('DISABLED');
 assertNamespace();
 const root=process.env.MKM_ENROLLMENT_KEY_DIRECTORY;directory(root);
 const uid=Number((await exec('/usr/bin/id',['-u','mkm_maintenance'],{env,timeout:3000})).stdout.trim());
 const gid=Number((await exec('/usr/bin/id',['-g','mkm_maintenance'],{env,timeout:3000})).stdout.trim());
 if(!Number.isInteger(uid)||uid<1||!Number.isInteger(gid)||gid<1)throw Error('ACCOUNT');
 const run=(cmd,args,unprivileged=false)=>exec(cmd,args,{env,timeout:15000,maxBuffer:16384,...(unprivileged?{uid,gid}:{})});
 const target=id=>{validateId(id);return path.join(root,id);};
 function owned(dir,id){directory(dir);if(file(path.join(dir,'auto-enrollment')).trim()!==id)throw Error('OWNER');}
 function write(p,data){fs.writeFileSync(p,data,{flag:'wx',mode:0o400});fs.chownSync(p,0,gid);fs.chmodSync(p,0o440);}
 async function ensureKey(id,mayCreate){
  const dir=target(id);
  if(!exists(dir)){
   if(!mayCreate)throw Error('KEY_MISSING');
   const tmp=fs.mkdtempSync(path.join(root,'.enrollment-'));
   try{
    await run('/usr/bin/ssh-keygen',['-q','-t','ed25519','-N','','-C','mkm-'+id,'-f',path.join(tmp,'id_ed25519')]);
    const p=path.join(tmp,'id_ed25519');fs.chownSync(p,0,gid);fs.chmodSync(p,0o440);
    fs.unlinkSync(p+'.pub');write(path.join(tmp,'auto-enrollment'),id+'\n');
    fs.chownSync(tmp,0,gid);fs.chmodSync(tmp,0o750);fs.renameSync(tmp,dir);
   }finally{if(exists(tmp))fs.rmSync(tmp,{recursive:true,force:true});}
  }
  owned(dir,id);const p=path.join(dir,'id_ed25519');
  // Validate metadata without reading private contents into JavaScript.
  const st=fs.lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.uid!==0||st.gid!==gid||st.nlink!==1||(st.mode&0o777)!==0o440||st.size<1||st.size>16384)throw Error('PRIVATE_KEY');
  return publicKey((await run('/usr/bin/ssh-keygen',['-y','-f',p],true)).stdout);
 }
 async function probe(job){
  const dir=target(job.id);owned(dir,job.id);const kh=path.join(dir,'known_hosts');
  // First trust derives from the exact authenticated WireGuard route, not the public Internet.
  // Pin before authentication. A retry cannot replace an existing pin.
  if(!exists(kh)){
   const raw=(await run('/usr/bin/ssh-keyscan',['-T','5','-t','rsa','-p','22',job.host],true)).stdout;
   const lines=raw.split(/\r?\n/).filter(x=>x&&!x.startsWith('#'));
   if(lines.length!==1)throw Error('HOST_KEY');
   fingerprint(lines[0],job.host);write(kh,lines[0]+'\n');
  }
  const pin=fingerprint(file(kh),job.host);
  const files=loadSshFiles(root,job.id,job.host,pin);
  const {stdout}=await run('/usr/bin/ssh',buildIdentityArgs(job.host,files),true);
  if(!/^[^\x00-\x1f\x7f]{1,255}\r?\n?$/.test(stdout)||!stdout.trim())throw Error('IDENTITY');
  return {pin,identity:stdout.trim()};
 }
 const wg=createWireguardAdapter({name:'mkm-hub',hubPublicKey:process.env.MKM_ENROLLMENT_HUB_PUBLIC_KEY});
 const client=new Client({...agentDatabaseConfig({WIREGUARD_AGENT_DB_SOCKET:'/run/postgresql',WIREGUARD_AGENT_DB_NAME:process.env.MKM_ENROLLMENT_DB_NAME,WIREGUARD_AGENT_DB_PORT:process.env.MKM_ENROLLMENT_DB_PORT}),user:'mkm_enrollment_worker',statement_timeout:8000});
 await client.connect();try{console.log(JSON.stringify({status:await runOnce(client,{inspect:wg.inspect,ensureKey,probe})}));}finally{await client.end();}
}
main().catch(()=>{console.error('MAINTENANCE_ENROLLMENT_FAILED');process.exitCode=1;});
