const {createConnection}=require('node:net');
const {lstatSync}=require('node:fs');
const SOCKET='/run/mkm-enrollment-probe.sock';
const MAX=8192;
const {deploymentProfile,profileAddress}=require('../../config/deploymentProfile');
function requestShape(value,profile='lab'){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('PROBE_INPUT');
 const {op,id,host,pin}=value;
 if(typeof id!=='string'||! /^[1-9]\d{0,18}$/.test(id)||BigInt(id)>9223372036854775807n)throw Error('PROBE_INPUT');
 const fields=op==='derive'?['op','id']:op==='scan'?['op','id','host']:op==='probe'?['op','id','host','pin']:[];
 if(!fields.length||Object.keys(value).length!==fields.length||fields.some(k=>!Object.hasOwn(value,k)))throw Error('PROBE_INPUT');
 if(op!=='derive'){try{profileAddress(profile,host);}catch{throw Error('PROBE_INPUT');}}
 if(op==='probe'&&(typeof pin!=='string'||! /^SHA256:[A-Za-z0-9+/]{43}$/.test(pin)))throw Error('PROBE_INPUT');
 return value;
}
function readFrame(stream,max=MAX){
 return new Promise((resolve,reject)=>{
  let data=Buffer.alloc(0),settled=false;
  function done(err,value){if(settled)return;settled=true;stream.removeListener('data',onData);stream.removeListener('end',onEnd);stream.removeListener('error',onError);if(err)reject(err);else resolve(value);}
  const onEnd=()=>done(Error('PROBE_FRAME'));const onError=()=>done(Error('PROBE_IO'));
  function onData(chunk){
   data=Buffer.concat([data,Buffer.from(chunk)]);if(data.length>max)return done(Error('PROBE_FRAME'));
   const end=data.indexOf(10);if(end<0)return;
   if(end!==data.length-1)return done(Error('PROBE_FRAME'));
   try{done(null,JSON.parse(data.subarray(0,end).toString('utf8')));}catch{done(Error('PROBE_FRAME'));}
  }
  stream.on('data',onData);stream.once('end',onEnd);stream.once('error',onError);
 });
}
async function callProbe(input,{profile='lab',socketPath=deploymentProfile(profile).enrollmentSocket,timeout=18000}={}){
 requestShape(input,profile);
 const st=lstatSync(socketPath);if(!st.isSocket()||st.uid!==0||(st.mode&0o777)!==0o600)throw Error('PROBE_SOCKET');
 const socket=createConnection(socketPath);
 // Keep an error handler until destroy, even if a response has already arrived.
 socket.on('error',()=>{});
 let timer;
 try{
  const response=readFrame(socket);
  socket.write(JSON.stringify(input)+'\n');
  const answer=await Promise.race([response,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('PROBE_TIMEOUT')),timeout);})]);
  if(!answer||typeof answer!=='object'||Array.isArray(answer)||answer.ok!==true||Object.keys(answer).length!==2||!Object.hasOwn(answer,'data'))throw Error('PROBE_REFUSED');
  return answer.data;
 }finally{clearTimeout(timer);socket.destroy();}
}
module.exports={SOCKET,MAX,requestShape,readFrame,callProbe};
