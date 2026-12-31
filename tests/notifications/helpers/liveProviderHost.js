'use strict';
// Only host process knows actual provider credentials. Docker exec stdio is
// not a general proxy. No provider URL, command, file path or SQL from child.
const {spawn,execFileSync}=require('node:child_process');
const readline=require('node:readline');
const fs=require('node:fs');
const {loadRuntimeCredentials}=require('../../../src/modules/notifications/runtime/runtimeCredentials');
const {verifyProviders}=require('../../../src/modules/notifications/runtime/providerPreflight');
const {createTelegramClient}=require('../../../src/modules/notifications/telegram/telegramClient');
const {createBrevoClient}=require('../../../src/modules/notifications/email/brevoClient');
const {normalizeDestination}=require('../../../src/modules/notifications/recipientVault');
const {ROLES}=require('../../../src/modules/notifications/runtime/runtimePlan');
const {createLiveProviderPolicy}=require('./liveProviderPolicy');
const children=[];
let stopping=false;
function stop(code){
 if(stopping)return;stopping=true;
 for(const c of children){c.stdin.end();c.kill();}
 process.exitCode=code;
}
process.once('SIGTERM',()=>stop(0));process.once('SIGINT',()=>stop(0));
async function main(){
 const [cid,dir,email,readyFile]=process.argv.slice(2);
 if(process.argv.length!==6||!/^[a-f0-9]{64}$/.test(cid)||!dir.startsWith('/tmp/mkm-live-provider.')||readyFile!==dir+'/ready')throw Error('Invalid lab context');
 if(execFileSync('docker',['inspect','-f','{{.HostConfig.NetworkMode}} {{.HostConfig.AutoRemove}}',cid],{encoding:'utf8'}).trim()!=='none true')throw Error('Isolation required');
 const tg=loadRuntimeCredentials({mode:'telegram',directory:dir}),mail=loadRuntimeCredentials({mode:'email',directory:dir});
 const preflight=await verifyProviders({directory:dir});
 const telegram=createTelegramClient({token:tg.token}),brevo=createBrevoClient({apiKey:mail.apiKey,senderEmail:mail.senderEmail});
 // Operator selects their own chat by a fresh private /start with
 // random pairing token before forwarding ANY provider requests.
 const nonce=fs.readFileSync(dir+'/pair','utf8').trim();
 if(!/^[a-f0-9]{32}$/.test(nonce))throw Error('Invalid pairing');
 normalizeDestination('email',email);
 console.log('MKM_LIVE_PAIR_WAIT: envie ao bot @'+preflight.botUsername+' o comando /start '+nonce);
 let offset,paired=false,chatId;
 const deadline=Date.now()+180000;
 while(!stopping&&Date.now()<deadline&&!paired){
  const updates=await telegram.getUpdates({offset,timeout:10});
  for(const u of updates){
   if(!Number.isSafeInteger(u?.update_id))throw Error('Invalid update');
   offset=Math.max(offset??0,u.update_id+1);
   const m=u.message;
   if(m?.chat?.type==='private'&&m.from?.is_bot===false&&!m.forward_origin&&m.from.id===m.chat.id&&Number.isSafeInteger(m.chat.id)&&m.chat.id>0&&m.text==='/start '+nonce){chatId=String(m.chat.id);paired=true;break;}
  }
 }
 if(!paired||stopping)throw Error('Pairing not confirmed');
 // Do not acknowledge the final batch via a new offset here. The poller
 // ignores the pairing phrase and handles subsequent ordinary /start.
 console.log('MKM_LIVE_PAIR_OK');
 const call=createLiveProviderPolicy({telegram,brevo,chatId,email});
 const base={botId:tg.botId,sender:mail.senderEmail};
 const secret={encryption:fs.readFileSync(dir+'/vault-encryption','utf8').trim(),lookup:fs.readFileSync(dir+'/vault-lookup','utf8').trim()};
 const modes=['broker','telegram-poll','publisher','telegram','email','digest','maintenance'];
 const ready=new Set();
 for(const mode of modes){
  const role=mode==='broker'?'mkm_notify_enroll':ROLES[mode];
  const child=spawn('docker',['exec','-i','-e','LD_LIBRARY_PATH=/opt/mkm-lab-native','-u',role,cid,'/usr/local/bin/mkm-lab-node','/opt/mkm-process-lab/tests/notifications/helpers/liveProviderChild.js',mode],{stdio:['pipe','pipe','inherit']});
  children.push(child);child.on('error',()=>stop(1));child.on('exit',()=>{if(!stopping){console.error('MKM_LIVE_PROCESS_EXIT',mode);stop(1)}});
  child.stdin.on('error',()=>stop(1));
  child.stdin.write(JSON.stringify({...base,...(['publisher','maintenance'].includes(mode)?{}:secret)})+'\n');
  const rl=readline.createInterface({input:child.stdout,crlfDelay:Infinity});
  let active=false,last=0;
  rl.on('line',async line=>{
   if(stopping)return;
   if(active||Buffer.byteLength(line)>512000){stop(1);return}
   active=true;
   try{
    const req=JSON.parse(line);
    if(req.type==='ready'&&!ready.has(mode)){
     ready.add(mode);console.log('MKM_LIVE_READY',mode);
     if(ready.size===modes.length)fs.writeFileSync(readyFile,'ready\n',{mode:0o600,flag:'wx'});
     return;
    }
    if(req.type!=='rpc'||req.seq!==last+1||!ready.has(mode))throw Error('Invalid RPC');
    last=req.seq;
    let reply;
    try{reply={seq:last,ok:true,result:await call(mode,req.method,req.args)}}
    catch(e){
     const codes=['RATE_LIMITED','FORBIDDEN','BAD_REQUEST','INVALID_CREDENTIALS','POLLING_CONFLICT','INVALID_CREDENTIALS_OR_PERMISSION','REQUEST_REJECTED','UNKNOWN_OUTCOME','INVALID_RESPONSE'];
     reply={seq:last,ok:false,code:codes.includes(e.code)?e.code:'UNKNOWN_OUTCOME',retryAfter:Number.isSafeInteger(e.retryAfter)?e.retryAfter:undefined};
     if(e.code==='POLLING_CONFLICT'){console.error('MKM_LIVE_POLLING_CONFLICT');stop(1);return;}
    }
    if(!stopping)child.stdin.write(JSON.stringify(reply)+'\n');
   }catch{stop(1)}finally{active=false}
  });
 }
}
main().catch(()=>{console.error('MKM_LIVE_HOST_FAILED');stop(1)});
