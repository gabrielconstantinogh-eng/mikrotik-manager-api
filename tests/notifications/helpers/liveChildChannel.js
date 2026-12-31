'use strict';
const readline=require('node:readline');
// Independent input reader: stop is observed even while idle or waiting
// for a provider. An already-issued RPC may finish; never start another.
function createLiveChildChannel({input,write,controller}){
 const lines=readline.createInterface({input,crlfDelay:Infinity});
 let initial=true,seq=0,pending=null,chain=Promise.resolve();
 let resolveConfig,rejectConfig;
 const config=new Promise((resolve,reject)=>{resolveConfig=resolve;rejectConfig=reject});
 function emit(x){write(JSON.stringify(x)+'\n')}
 function broken(){
  controller.abort();
  if(initial){initial=false;rejectConfig(Error('Missing configuration'));}
  if(pending){const p=pending;pending=null;p.reject(Error('UNKNOWN_OUTCOME'));}
 }
 lines.on('close',broken);
 lines.on('line',line=>{
  try{
   const x=JSON.parse(line);
   if(initial){initial=false;resolveConfig(x);return}
   if(x?.type==='stop'){controller.abort();return}
   if(!pending||x?.seq!==pending.seq)throw Error('Invalid reply');
   const p=pending;pending=null;
   if(x.ok===true)p.resolve(x.result);
   else{const e=Error('Provider request failed');e.code=x.code;e.retryAfter=x.retryAfter;p.reject(e)}
  }catch{broken();lines.close();}
 });
 function rpc(method,args={}){
  const task=chain.then(()=>{
   const {signal,...clean}=args;
   if(signal?.aborted||controller.signal.aborted)throw Error('UNKNOWN_OUTCOME');
   return new Promise((resolve,reject)=>{
    pending={seq:++seq,resolve,reject};
    try{emit({type:'rpc',seq,method,args:clean})}catch{broken()}
   });
  });
  chain=task.catch(()=>{});return task;
 }
 return {config,rpc,emit,close(){lines.close();input.destroy()}};
}
module.exports={createLiveChildChannel};
