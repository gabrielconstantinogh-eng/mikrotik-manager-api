'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {privateCredentialFile}=require('./credentialAccess');
const {createRecipientVault,normalizeDestination,id}=require('../recipientVault');
const MODES=new Set(['telegram','telegram-poll','email','digest','maintenance','publisher']);
// Read systemd LoadCredential files, never dotenv or CLI arguments.
// The directory is chosen by systemd; exact names are internal constants.
function readCredential(directory,name){
 if(typeof directory!=='string'||!path.isAbsolute(directory)||!['vault-encryption','vault-lookup','telegram-token','telegram-bot-id','brevo-key','brevo-sender'].includes(name))
  throw Error('Invalid credential source');
 let fd;
 try{
  fd=fs.openSync(path.join(directory,name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  const stat=fs.fstatSync(fd);
  if(!privateCredentialFile({fd,stat,directory}))throw Error('Unsafe credential');
  const buf=Buffer.alloc(4097);
  let n=0;
  while(n<buf.length){const k=fs.readSync(fd,buf,n,buf.length-n,null);if(!k)break;n+=k;}
  if(n>4096)throw Error('Oversized credential');
  const value=buf.subarray(0,n).toString('utf8').replace(/\r?\n$/,'');
  if(!value||/[\x00-\x20\x7f]/.test(value))throw Error('Invalid credential');
  return value;
 }catch{throw Error('Notification credential unavailable or invalid: '+name);}
 finally{if(fd!==undefined)fs.closeSync(fd);}
}
function decodeKey(value){
 if(!/^[A-Za-z0-9+/]{43}=$/.test(value))throw Error('Invalid vault key');
 const bytes=Buffer.from(value,'base64');
 if(bytes.length!==32||bytes.toString('base64')!==value)throw Error('Invalid vault key');
 return bytes;
}
function loadRuntimeCredentials({mode,directory}={}){
 if(!MODES.has(mode))throw Error('Invalid notification runtime mode');
 if(mode==='maintenance'||mode==='publisher')return Object.freeze({});
 const read=name=>readCredential(directory,name);
 const encryptionKey=decodeKey(read('vault-encryption')),lookupKey=decodeKey(read('vault-lookup'));
 let vault;
 try{vault=createRecipientVault({encryptionKey,lookupKey});}
 finally{encryptionKey.fill(0);lookupKey.fill(0);}
 if(mode==='telegram'||mode==='telegram-poll'){
  const token=read('telegram-token');
  if(!/^[1-9][0-9]{4,19}:[A-Za-z0-9_-]{20,100}$/.test(token))throw Error('Invalid Telegram credential');
  const botId=id(read('telegram-bot-id'),'botId');
  if(token.split(':')[0]!==botId)throw Error('Telegram identity mismatch');
  return Object.freeze({vault,token,botId});
 }
 const apiKey=read('brevo-key');
 if(!/^[!-~]{16,512}$/.test(apiKey))throw Error('Invalid Brevo credential');
 const senderEmail=normalizeDestination('email',read('brevo-sender'));
 return Object.freeze({vault,apiKey,senderEmail});
}
module.exports={loadRuntimeCredentials,decodeKey};
