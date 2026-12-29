'use strict';
const os=require('node:os');
const {runWorkerProcess}=require('../src/modules/notifications/runtime/workerProcess');
const {runtimePlan}=require('../src/modules/notifications/runtime/runtimePlan');
async function main(){
 if(process.argv.length!==3)throw Error('Invalid invocation');
 const mode=process.argv[2],enabled=process.env.MKM_NOTIFICATION_ENABLED??'0';
 runtimePlan({mode,enabled});
 const controller=new AbortController();
 const stop=()=>controller.abort();
 process.once('SIGTERM',stop);process.once('SIGINT',stop);
 try{
  const result=await runWorkerProcess({mode,enabled,directory:process.env.CREDENTIALS_DIRECTORY,
   identity:{uid:process.getuid(),username:os.userInfo().username},signal:controller.signal,
   createPool:config=>new (require('pg').Pool)(config)});
  console.log(JSON.stringify({component:'mkm-notifications',worker:mode,event:'process_exit',status:result.status}));
  process.exitCode=result.exitCode;
 }finally{process.removeListener('SIGTERM',stop);process.removeListener('SIGINT',stop);}
}
main().catch(()=>{console.error('MKM_NOTIFICATION_WORKER_FAILED');process.exitCode=78;});
