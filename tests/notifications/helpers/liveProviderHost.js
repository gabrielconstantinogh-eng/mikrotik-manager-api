'use strict';
// Only host process knows actual provider credentials. Docker exec stdio is
// not a general proxy. No provider URL, command, file path or SQL from child.
const {execFileSync}=require('node:child_process');
const {spawnDockerChild,startLiveRelay}=require('./liveRelaySession');
const fs=require('node:fs');
const {loadRuntimeCredentials}=require('../../../src/modules/notifications/runtime/runtimeCredentials');
const {verifyProviders}=require('../../../src/modules/notifications/runtime/providerPreflight');
const {createTelegramClient}=require('../../../src/modules/notifications/telegram/telegramClient');
const {createBrevoClient}=require('../../../src/modules/notifications/email/brevoClient');
const {normalizeDestination}=require('../../../src/modules/notifications/recipientVault');
const {createLiveProviderPolicy}=require('./liveProviderPolicy');
let stopping=false,session;
const controller=new AbortController();
function stop(){stopping=true;controller.abort();session?.stop();}
process.once('SIGTERM',stop);process.once('SIGINT',stop);
async function main(){
 const [cid,dir,email,readyFile]=process.argv.slice(2);
 if(process.argv.length!==6||!/^[a-f0-9]{64}$/.test(cid)||!dir.startsWith('/tmp/mkm-live-provider.')||readyFile!==dir+'/ready')throw Error('Invalid lab context');
 if(execFileSync('docker',['inspect','-f','{{.HostConfig.NetworkMode}} {{.HostConfig.AutoRemove}}',cid],{encoding:'utf8'}).trim()!=='none true')throw Error('Isolation required');
 const tg=loadRuntimeCredentials({mode:'telegram',directory:dir}),mail=loadRuntimeCredentials({mode:'email',directory:dir});
 const preflight=await verifyProviders({directory:dir});
 if(stopping)throw Error('Stopped before pairing');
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
  const updates=await telegram.getUpdates({offset,timeout:10,signal:controller.signal});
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
 session=startLiveRelay({spawnChild:mode=>spawnDockerChild(cid,mode),configFor:mode=>({...base,...(['publisher','maintenance'].includes(mode)?{}:secret)}),call,onReady:()=>fs.writeFileSync(readyFile,'ready\n',{mode:0o600,flag:'wx'})});
 if(stopping)session.stop();
 const result=await session.done;
 if(!result.ok)process.exitCode=1;
}
main().catch(()=>{console.error('MKM_LIVE_HOST_FAILED');session?.stop(true);process.exitCode=1});
