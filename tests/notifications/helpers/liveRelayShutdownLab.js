'use strict';
// Exercise the identical docker exec relay and seven real restricted child
// processes without provider credentials, internet, or operator interaction.
const {execFileSync}=require('node:child_process');
const {startLiveRelay,spawnDockerChild}=require('./liveRelaySession');
async function main(){
 const cid=process.argv[2];
 if(process.argv.length!==3||!/^[a-f0-9]{64}$/.test(cid)||execFileSync('docker',['inspect','-f','{{.HostConfig.NetworkMode}} {{.HostConfig.AutoRemove}}',cid],{encoding:'utf8'}).trim()!=='none true')throw Error('Invalid lab');
 let session,pollEntered=false,allReady=false,requested=false,releasePoll;
 const heldPoll=new Promise(resolve=>{releasePoll=resolve});
 function requestStop(){
  if(!allReady||!pollEntered||requested)return;
  requested=true;session.stop();
  // Deliberately finish an outstanding RPC after the shutdown request.
  setTimeout(()=>releasePoll([]),100);
 }
 const watchdog=setTimeout(()=>{releasePoll([]);session?.stop(true)},25000);
 session=startLiveRelay({spawnChild:mode=>spawnDockerChild(cid,mode),
  configFor:mode=>({botId:'12345',sender:'sender@example.org',...(['publisher','maintenance'].includes(mode)?{}:{encryption:Buffer.alloc(32,17).toString('base64'),lookup:Buffer.alloc(32,23).toString('base64')})}),
  onReady:()=>{allReady=true;requestStop()},
  call:async(mode,method)=>{
   if(method==='telegram.getMe')return {id:'12345',username:'fixture_bot'};
   if(mode==='telegram-poll'&&method==='telegram.getUpdates'){pollEntered=true;requestStop();return heldPoll;}
   throw Error('Unexpected provider operation');
  }});
 try{
  const result=await session.done;
  if(!requested||!result.ok)throw Error('Shutdown not verified');
  console.log('MKM_LIVE_RELAY_SHUTDOWN_LAB_OK');
 }finally{clearTimeout(watchdog);releasePoll([])}
}
main().catch(()=>{console.error('MKM_LIVE_RELAY_SHUTDOWN_LAB_FAILED');process.exitCode=1});
