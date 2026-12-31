'use strict';
const {spawn}=require('node:child_process');
const readline=require('node:readline');
const {ROLES}=require('../../../src/modules/notifications/runtime/runtimePlan');
const MODES=Object.freeze(['broker','telegram-poll','publisher','telegram','email','digest','maintenance']);
const CODES=['RATE_LIMITED','FORBIDDEN','BAD_REQUEST','INVALID_CREDENTIALS','POLLING_CONFLICT','INVALID_CREDENTIALS_OR_PERMISSION','REQUEST_REJECTED','UNKNOWN_OUTCOME','INVALID_RESPONSE'];
function spawnDockerChild(cid,mode){
 if(!/^[a-f0-9]{64}$/.test(cid)||!MODES.includes(mode))throw Error('Invalid child identity');
 const role=mode==='broker'?'mkm_notify_enroll':ROLES[mode];
 return spawn('docker',['exec','-i','-e','LD_LIBRARY_PATH=/opt/mkm-lab-native','-u',role,cid,'/usr/local/bin/mkm-lab-node','/opt/mkm-process-lab/tests/notifications/helpers/liveProviderChild.js',mode],{stdio:['pipe','pipe','inherit']});
}
// Explicit drain: keep pipe open for already-issued provider requests,
// then require stopped marker AND successful process close for every role.
function startLiveRelay({spawnChild,configFor,call,onReady=()=>{},log=console.log,shutdownMs=45000}){
 const records=[];let stopping=false,failed=false,finished=false,timer,resolveDone;
 const done=new Promise(resolve=>{resolveDone=resolve});
 function finish(){
  if(finished)return;
  finished=true;clearTimeout(timer);
  const clean=!failed&&stopping&&records.length===MODES.length&&records.every(r=>r.closed&&r.stopped&&r.code===0&&r.signal===null);
  if(clean)log('MKM_LIVE_ALL_PROCESSES_STOPPED_OK');
  resolveDone({ok:clean});
 }
 function send(r,data){
  if(r.closed||r.child.stdin.destroyed)return;
  r.child.stdin.write(JSON.stringify(data)+'\n');
 }
 function stop(error=false){
  if(finished)return;
  if(error)failed=true;
  if(stopping)return;
  stopping=true;
  for(const r of records)if(!r.closed)send(r,{type:'stop'});
  timer=setTimeout(()=>{
   failed=true;log('MKM_LIVE_SHUTDOWN_TIMEOUT');
   for(const r of records)if(!r.closed){r.child.stdin.destroy();r.child.stdout.destroy();r.child.kill('SIGKILL')}
   finish();
  },shutdownMs);
  if(records.every(r=>r.closed))finish();
 }
 try{
  for(const mode of MODES){
   const child=spawnChild(mode);
   const r={mode,child,ready:false,stopped:false,closed:false,active:false,last:0};
   records.push(r);
   child.on('error',()=>stop(true));
   child.stdin.on('error',()=>{if(!r.stopped)stop(true)});
   child.on('close',(code,signal)=>{
    r.closed=true;r.code=code;r.signal=signal;
    if(!stopping||!r.stopped||code!==0||signal!==null){log('MKM_LIVE_PROCESS_EXIT '+mode);stop(true)}
    else log('MKM_LIVE_STOPPED '+mode);
    if(records.every(x=>x.closed))finish();
   });
   const rl=readline.createInterface({input:child.stdout,crlfDelay:Infinity});
   rl.on('line',async line=>{
    if(finished)return;
    if(r.active||Buffer.byteLength(line)>512000){stop(true);return}
    r.active=true;
    try{
     const req=JSON.parse(line);
     if(req.type==='ready'&&!r.ready&&!r.stopped){
      r.ready=true;log('MKM_LIVE_READY '+mode);
      if(!stopping&&records.length===MODES.length&&records.every(x=>x.ready))onReady();
      return;
     }
     if(req.type==='stopped'&&stopping&&r.ready&&!r.stopped){r.stopped=true;child.stdin.end();return}
     if(req.type!=='rpc'||req.seq!==r.last+1||!r.ready||r.stopped)throw Error('Invalid RPC');
     r.last=req.seq;
     let reply;
     try{
      if(stopping)throw Error('Shutdown');
      reply={seq:r.last,ok:true,result:await call(mode,req.method,req.args)};
     }catch(e){
      reply={seq:r.last,ok:false,code:CODES.includes(e.code)?e.code:'UNKNOWN_OUTCOME',retryAfter:Number.isSafeInteger(e.retryAfter)?e.retryAfter:undefined};
      if(e.code==='POLLING_CONFLICT'){log('MKM_LIVE_POLLING_CONFLICT');stop(true)}
     }
     if(!finished)send(r,reply);
    }catch{stop(true)}finally{r.active=false}
   });
   send(r,configFor(mode));
  }
 }catch{stop(true)}
 return {done,stop};
}
module.exports={MODES,spawnDockerChild,startLiveRelay};
