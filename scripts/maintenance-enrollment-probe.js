// Socket-activated OpenSSH operations. No SQL, key writes, or arbitrary commands.
const fs=require('node:fs');const path=require('node:path');
const {execFile}=require('node:child_process');const {promisify}=require('node:util');
const {publicKey,fingerprint}=require('../src/modules/maintenance/enrollmentContract');
const {buildIdentityArgs,loadSshFiles,assertNamespace}=require('../src/modules/maintenance/maintenanceSsh');
const {requestShape,readFrame}=require('../src/modules/maintenance/enrollmentProbeProtocol');
const exec=promisify(execFile);
const {deploymentProfile}=require('../src/config/deploymentProfile');
const env={PATH:'/usr/bin:/bin',HOME:'/nonexistent',LC_ALL:'C'};
function requireUnprivileged(profile){
 const s=fs.readFileSync('/proc/self/status','utf8');
 if(process.getuid()===0||process.geteuid()===0||!/^NoNewPrivs:\s+1$/m.test(s)||!['CapInh','CapPrm','CapEff','CapBnd','CapAmb'].every(n=>new RegExp('^'+n+':\\s+0+$','m').test(s)))throw Error('PROBE_PRIVILEGES');
 assertNamespace(undefined,profile);
}
function keyPath(root,id){
 if(typeof root!=='string'||!path.isAbsolute(root)||path.normalize(root)!==root||root==='/')throw Error('PROBE_PATH');
 const dir=path.join(root,id);
 for(let d=dir;;d=path.dirname(d)){const s=fs.lstatSync(d);if(!s.isDirectory()||s.uid!==0||(s.mode&0o022)!==0)throw Error('PROBE_PATH');if(d==='/')break;}
 const check=p=>{const s=fs.lstatSync(p);if(!s.isFile()||s.uid!==0||s.gid!==process.getgid()||s.nlink!==1||(s.mode&0o777)!==0o440||s.size<1||s.size>16384)throw Error('PROBE_FILE');return p;};
 if(fs.readFileSync(check(path.join(dir,'auto-enrollment')),'utf8')!==id+'\n')throw Error('PROBE_OWNER');
 return check(path.join(dir,'id_ed25519'));
}
async function main(){
 const profile=deploymentProfile(process.env.MKM_DEPLOYMENT_PROFILE ?? 'lab');
 requireUnprivileged(profile.name);
 const req=requestShape(await readFrame(process.stdin,1024),profile.name);process.stdin.pause();
 const root=process.env.MKM_ENROLLMENT_KEY_DIRECTORY;
 if(profile.name==='primary'&&root!==profile.maintenanceKeys)throw Error('PROBE_PATH');
 const key=keyPath(root,req.id);
 const run=async(cmd,args)=>(await exec(cmd,args,{env,timeout:14000,maxBuffer:16384})).stdout;
 if(req.op==='derive')return publicKey(await run('/usr/bin/ssh-keygen',['-y','-f',key]));
 if(req.op==='scan'){
  const lines=(await run('/usr/bin/ssh-keyscan',['-4','-T','5','-t','rsa','-p','22',req.host])).split(/\r?\n/).filter(x=>x&&!x.startsWith('#'));
  if(lines.length!==1)throw Error('PROBE_HOST_KEY');fingerprint(lines[0],req.host);return lines[0];
 }
 const files=loadSshFiles(root,req.id,req.host,req.pin,profile.name);
 const out=await run('/usr/bin/ssh',buildIdentityArgs(req.host,files,profile.name));
 if(!/^[^\x00-\x1f\x7f]{1,255}\r?\n?$/.test(out)||!out.trim())throw Error('PROBE_IDENTITY');return out.trim();
}
function reply(value,code){process.stdout.write(JSON.stringify(value)+'\n',()=>process.exit(code));}
main().then(data=>reply({ok:true,data},0),e=>{
 const allowed=new Set(['PROBE_PRIVILEGES','PROBE_INPUT','PROBE_PATH','PROBE_FILE','PROBE_OWNER','PROBE_FRAME','PROBE_IO','PROBE_HOST_KEY','PROBE_IDENTITY','INVALID_NAMESPACE','INVALID_SSH_PIN','SSH_PIN_MISMATCH','INVALID_ENROLLMENT_KEY','INVALID_HOST_KEY','INSECURE_MAINTENANCE_DIRECTORY','INSECURE_MAINTENANCE_FILE','EACCES','EPERM','ENOENT','ETIMEDOUT']);
 const code=allowed.has(e?.code)?e.code:allowed.has(e?.message)?e.message:typeof e?.code==='number'?'OPENSSH_COMMAND_FAILED':'UNKNOWN';
 console.error('MKM_ENROLLMENT_PROBE_FAILED '+code);reply({ok:false},1);
});
