'use strict';
const fs=require('node:fs'),os=require('node:os'),readline=require('node:readline');
const {Pool}=require('pg');
const {ROLES,runtimePlan}=require('../../../src/modules/notifications/runtime/runtimePlan');
const {composeWorker}=require('../../../src/modules/notifications/runtime/workerComposition');
const {createEquipmentScope}=require('../../../src/modules/notifications/runtime/equipmentScope');
const {createRecipientVault}=require('../../../src/modules/notifications/recipientVault');
const {createEnrollmentBroker}=require('../../../src/modules/notifications/runtime/enrollmentBroker');
const {createEnrollmentServer}=require('../../../src/modules/notifications/runtime/enrollmentTransport');
const {createWorkerReporter}=require('../../../src/modules/notifications/runtime/workerObservability');
const mode=process.argv[2],role=mode==='broker'?'mkm_notify_enroll':ROLES[mode];
const controller=new AbortController();
const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
const iterator=lines[Symbol.asyncIterator]();
function emit(x){process.stdout.write(JSON.stringify(x)+'\n');}
let sequence=0,chain=Promise.resolve();
function rpc(method,args={}){
 const task=chain.then(async()=>{
  const seq=++sequence;
  const {signal,...clean}=args;
  if(signal?.aborted||controller.signal.aborted)throw Error('UNKNOWN_OUTCOME');
  emit({type:'rpc',seq,method,args:clean});
  const line=await iterator.next();
  if(line.done)throw Error('UNKNOWN_OUTCOME');
  const reply=JSON.parse(line.value);
  if(reply.seq!==seq)throw Error('UNKNOWN_OUTCOME');
  if(!reply.ok){const e=Error('Provider request failed');e.code=reply.code;e.retryAfter=reply.retryAfter;throw e;}
  return reply.result;
 });
 chain=task.catch(()=>{});return task;
}
async function main(){
 if(!role||process.argv.length!==3||os.userInfo().username!==role||process.getuid()===0||!fs.existsSync('/.dockerenv')||fs.readFileSync('/tmp/mkm-process-lab-marker','utf8')!=='MKM_DISPOSABLE_PROCESS_LAB_V1\n'||fs.readFileSync('/proc/net/route','utf8').trim().split('\n').length!==1)throw Error('Isolation required');
 const first=await iterator.next();if(first.done)throw Error('Missing configuration');
 const config=JSON.parse(first.value);
 const pool=new Pool({...runtimePlan({mode:mode==='broker'?'publisher':mode,enabled:'1'}).database,user:role,host:'/var/run/postgresql'});
 pool.on('error',()=>{});
 lines.on('close',()=>controller.abort());
 process.once('SIGTERM',()=>controller.abort());
 process.once('SIGINT',()=>controller.abort());
 try{
  const row=(await pool.query('SELECT current_user AS role,inet_server_addr() IS NULL AS local')).rows[0];
  if(row?.role!==role||row.local!==true)throw Error('Wrong DB identity');
  const vault=['publisher','maintenance'].includes(mode)?undefined:createRecipientVault({encryptionKey:Buffer.from(config.encryption,'base64'),lookupKey:Buffer.from(config.lookup,'base64')});
  const telegram={getMe:args=>rpc('telegram.getMe',args),getUpdates:args=>rpc('telegram.getUpdates',args),sendMessage:args=>rpc('telegram.sendMessage',args)};
  const brevo={sendMessage:args=>rpc('brevo.sendMessage',args)};
  if(mode==='broker'){
   const server=createEnrollmentServer({broker:createEnrollmentBroker({pool,vault,telegram,brevo,botId:config.botId})});
   const socket='/tmp/mkm-enrollment-integration/broker.sock';
   await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socket,resolve)});
   fs.chmodSync(socket,0o660);
   emit({type:'ready'});
   await new Promise(resolve=>{if(controller.signal.aborted)resolve();else controller.signal.addEventListener('abort',resolve,{once:true})});
   await new Promise(resolve=>server.close(resolve));return;
  }
  const reporter=createWorkerReporter({mode,write:line=>process.stderr.write(line+'\n')});
  const worker=composeWorker({mode,enabled:'1',pool,credentials:{vault,token:'relay',botId:config.botId,apiKey:'relay',senderEmail:config.sender},scope:['publisher','telegram','email','digest'].includes(mode)?createEquipmentScope(mode):undefined,telegramStart:mode==='telegram-poll',telegramFactory:()=>telegram,brevoFactory:()=>brevo,report:reporter.report});
  emit({type:'ready'});
  const result=await worker.run({signal:controller.signal});
  if(result.status!=='stopped')throw Error('Worker stopped unexpectedly');
 }finally{await pool.end();lines.close();process.stdin.destroy();}
}
main().catch(()=>{console.error('MKM_LIVE_CHILD_FAILED');process.exitCode=1;lines.close();process.stdin.destroy()});
