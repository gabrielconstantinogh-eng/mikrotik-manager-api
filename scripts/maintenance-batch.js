const {Client}=require('pg');const fs=require('node:fs/promises');const path=require('node:path');
const {execFile}=require('node:child_process');const {promisify}=require('node:util');
const {agentDatabaseConfig}=require('../src/modules/wireguard/wireguardAgentDatabase');
const {runBatch}=require('../src/modules/maintenance/maintenanceBatch');
const exec=promisify(execFile);
async function main(){
 const mode=process.argv[2];if(process.env.MKM_MAINTENANCE_BATCH_ENABLED!=='1'||process.getuid()===0||process.argv.length!==3||!['ssh','verify'].includes(mode))throw Error('DISABLED');
 const ssh=mode==='ssh',prefix=ssh?'MKM_MAINTENANCE':'MKM_VERIFY';
 const root=ssh?'/var/lib/mkm-maintenance-renewal':'/var/lib/mkm-renewal-verify-batch';
 if(process.env.STATE_DIRECTORY!==root)throw Error('STATE_DIRECTORY');
 const st=await fs.lstat(root);if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077)!==0)throw Error('STATE_MODE');
 const cursor=path.join(root,'.batch-cursor');
 const client=new Client({...agentDatabaseConfig({WIREGUARD_AGENT_DB_SOCKET:process.env[prefix+'_DB_SOCKET'],WIREGUARD_AGENT_DB_NAME:process.env[prefix+'_DB_NAME'],WIREGUARD_AGENT_DB_PORT:process.env[prefix+'_DB_PORT']}),user:ssh?'mkm_maintenance':'mkm_renewal_verify',statement_timeout:8000});
 await client.connect();try{
 if(!ssh)await client.query('SET ROLE mkm_certificate_verifier');
 const result=await runBatch({
 readCursor:async()=>{try{return (await fs.readFile(cursor,'utf8')).trim();}catch(e){if(e.code==='ENOENT')return '0';throw e;}},
 next:async after=>(await client.query('SELECT public.mkm_maintenance_schedule_ids($1::bigint) AS id',[after])).rows[0]?.id,
 saveCursor:async target=>{const tmp=cursor+'.tmp';await fs.unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});await fs.writeFile(tmp,target+'\n',{flag:'wx',mode:0o600});await fs.rename(tmp,cursor);},
 execute:async id=>{const script=path.join(__dirname,ssh?'maintenance-renewal-step.js':'renewal-verify-step.js');const args=[process.execPath,script,id];await exec(ssh?'/usr/bin/flock':process.execPath,ssh?['-n',path.join(root,id+'.lock'),...args]:args.slice(1),{timeout:ssh?145000:55000,maxBuffer:65536});}
 });console.log(JSON.stringify(result));
 }finally{await client.end();}
}
main().catch(()=>{console.error('MAINTENANCE_BATCH_FAILED');process.exitCode=1;});
