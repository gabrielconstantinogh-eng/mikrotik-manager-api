// Fixed lab/production-independent runtime. Run only in a reviewed supervisor.
const {Client}=require('pg');
const {execFile}=require('node:child_process');const {promisify}=require('node:util');
const {statSync}=require('node:fs');
const {key}=require('../src/modules/provisioning/lifecycleOperator');
const {runOnce}=require('../src/modules/provisioning/decommissionWorker');
const exec=promisify(execFile);
async function main(){
 if(process.env.MKM_DECOMMISSION_WORKER_ENABLED!=='1'||process.getuid()===0)throw Error('DISABLED');
 const db=process.env.MKM_DECOMMISSION_DB_NAME,port=Number(process.env.MKM_DECOMMISSION_DB_PORT),hub=key(process.env.MKM_DECOMMISSION_HUB_PUBLIC_KEY);
 if(!/^[a-z][a-z0-9_]{0,62}$/.test(db||'')||!Number.isInteger(port)||port<1||port>65535)throw Error('CONFIG');
 // Supervisor bind-mounts the namespace handle, no host networking fallback.
 const self=statSync('/proc/self/ns/net'),expected=statSync('/run/mkm-decommission-netns');
 if(self.ino!==expected.ino||self.dev!==expected.dev)throw Error('NAMESPACE');
 const wg=async field=>(await exec('/usr/bin/wg',['show','mkm-hub',field],{timeout:5000,maxBuffer:1048576,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}})).stdout;
 const inspect=async()=>{if((await wg('public-key')).trim()!==hub)throw Error('HUB');const interfaces=(await exec('/usr/bin/wg',['show','interfaces'],{timeout:5000,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}})).stdout.trim();if(interfaces!=='mkm-hub')throw Error('UNEXPECTED_INTERFACES');const raw=await wg('allowed-ips');if((await wg('public-key')).trim()!==hub)throw Error('HUB');return raw;};
 const client=new Client({host:'/run/postgresql',port,database:db,user:'mkm_decommission_worker',password:'',ssl:false,options:'-c search_path=pg_catalog,public',connectionTimeoutMillis:3000,statement_timeout:60000});
 await client.connect();try{console.log(JSON.stringify({status:await runOnce(client,{inspect})}));}finally{await client.end();}
}
main().catch(()=>{console.error('DECOMMISSION_WORKER_FAILED');process.exitCode=1;});
