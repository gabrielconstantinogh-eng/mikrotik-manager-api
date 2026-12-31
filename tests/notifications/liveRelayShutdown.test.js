'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const readline=require('node:readline');
const {createLiveChildChannel}=require('./helpers/liveChildChannel');
const {startLiveRelay,MODES}=require('./helpers/liveRelaySession');
test('child observes stop while RPC pending, drains reply and refuses new RPC',async()=>{
 const input=new PassThrough(),controller=new AbortController(),output=[];
 const c=createLiveChildChannel({input,controller,write:s=>output.push(JSON.parse(s))});
 input.write('{"fixture":true}\n');assert.deepEqual(await c.config,{fixture:true});
 const pending=c.rpc('telegram.getUpdates',{});
 await new Promise(resolve=>setImmediate(resolve));
 input.write('{"type":"stop"}\n');assert.equal(controller.signal.aborted,true);
 input.write(JSON.stringify({seq:output[0].seq,ok:true,result:[]})+'\n');
 assert.deepEqual(await pending,[]);
 await assert.rejects(c.rpc('telegram.getUpdates',{}));c.close();
});
function fakeChild(mode,{badExit=false,hang=false}={}){
 const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();
 const lines=readline.createInterface({input:child.stdin});
 let ready=false;
 function close(code,signal=null){lines.close();child.stdout.end();queueMicrotask(()=>child.emit('close',code,signal))}
 child.kill=()=>{close(null,'SIGKILL');return true};
 lines.on('line',line=>{
  const x=JSON.parse(line);
  if(!ready){ready=true;queueMicrotask(()=>child.stdout.write('{"type":"ready"}\n'));return}
  if(x.type==='stop'&&!hang){
   if(!badExit)child.stdout.write('{"type":"stopped"}\n');
   close(badExit?1:0);
  }
 });
 return child;
}
test('relay requires seven clean exits and treats early exit or timeout as failure',async()=>{
 for(const scenario of ['clean','bad','hang']){
  const logs=[];
  const session=startLiveRelay({spawnChild:mode=>fakeChild(mode,{badExit:scenario==='bad'&&mode==='broker',hang:scenario==='hang'&&mode==='broker'}),configFor:()=>({}),call:async()=>{},onReady:()=>queueMicrotask(()=>session.stop()),log:x=>logs.push(x),shutdownMs:50});
  const result=await session.done;
  assert.equal(result.ok,scenario==='clean');
  assert.equal(logs.includes('MKM_LIVE_ALL_PROCESSES_STOPPED_OK'),scenario==='clean');
  if(scenario==='clean')assert.equal(logs.filter(x=>x.startsWith('MKM_LIVE_STOPPED ')).length,MODES.length);
 }
});
