'use strict';
const http=require('node:http');
const {id,channelName,normalizeDestination}=require('../recipientVault');
const SOCKET='/run/mkm-notification-enrollment/broker.sock';
const MAX_BYTES=4096;
function requestFields(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!['actorUserId','sessionId','channel','destination','recipientId'].includes(k)))throw Error('Invalid request');
 const actorUserId=id(raw.actorUserId),sessionId=id(raw.sessionId),channel=channelName(raw.channel);
 if(raw.recipientId!==null&&raw.recipientId!==undefined){
  if(raw.destination!==undefined)throw Error('Unexpected destination');
  return {actorUserId,sessionId,channel,recipientId:id(raw.recipientId)};
 }
 const destination=normalizeDestination(channel,raw.destination);
 if(channel==='telegram')id(destination);
 return {actorUserId,sessionId,channel,destination,recipientId:null};
}
function responseFields(r){
 if(['challenge_sent','challenge_delivery_unconfirmed'].includes(r?.status))return {status:r.status,recipientId:id(r.recipientId)};
 if(['unavailable','already_registered','limit','invalid'].includes(r?.status))return {status:r.status};
 if(r?.status==='rate_limited'&&Number.isSafeInteger(r.retryAfterSeconds)&&r.retryAfterSeconds>0)return {status:r.status,retryAfterSeconds:r.retryAfterSeconds};
 throw Error('Invalid response');
}
async function readJson(stream){
 let bytes=0;const chunks=[];
 for await(const chunk of stream){bytes+=chunk.length;if(bytes>MAX_BYTES)throw Error('Oversized body');chunks.push(chunk);}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function createEnrollmentServer({broker}){
 if(typeof broker?.request!=='function')throw Error('Broker required');
 let active=0;
 const server=http.createServer({maxHeaderSize:4096,requestTimeout:10000,headersTimeout:5000,keepAliveTimeout:1000},async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');res.setHeader('Connection','close');
  const send=(code,data)=>{if(!res.destroyed){res.statusCode=code;res.end(JSON.stringify(data));}};
  if(req.method!=='POST'||req.url!=='/enrollment'||req.headers['content-type']!=='application/json'){req.resume();return send(404,{status:'unavailable'});}
  if(active>=4){req.resume();return send(503,{status:'unavailable'});}
  active++;
  try{
   let args;
   try{args=requestFields(await readJson(req));}catch{return send(400,{status:'invalid'});}
   const controller=new AbortController();
   const timeout=setTimeout(()=>controller.abort(),35000);
   try{send(200,responseFields(await broker.request({...args,signal:controller.signal})));}finally{clearTimeout(timeout);}
  }catch{send(503,{status:'unavailable'});}finally{active--;}
 });
 server.maxConnections=16;
 return server;
}
function createEnrollmentClient({socketPath=SOCKET}={}){
 // socketPath is a trusted startup dependency, never derived from HTTP input.
 return Object.freeze({request(raw){
  const body=JSON.stringify(requestFields(raw));
  return new Promise((resolve,reject)=>{
   let timer;
   const fail=()=>{clearTimeout(timer);reject(Error('Enrollment transport unavailable'));};
   const req=http.request({socketPath,path:'/enrollment',method:'POST',agent:false,headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}},async res=>{
    try{if(res.statusCode!==200)throw Error('Unavailable');const result=responseFields(await readJson(res));clearTimeout(timer);resolve(result);}catch{fail();}
   });
   timer=setTimeout(()=>req.destroy(Error('Timeout')),40000);
   req.on('error',fail);req.end(body);
  });
 }});
}
module.exports={SOCKET,createEnrollmentServer,createEnrollmentClient,requestFields,responseFields};
