'use strict';
const crypto=require('node:crypto');

const KEY_BYTES=32;
const MAX_DESTINATION_BYTES=320;
function id(value,name='userId'){
 if(typeof value!=='string'||!/^[1-9][0-9]{0,18}$/.test(value)||
    BigInt(value)>9223372036854775807n)
  throw Error('Invalid '+name);
 return value;
}
function channelName(channel){
 if(channel!=='email'&&channel!=='telegram')throw Error('Invalid channel');
 return channel;
}
function normalizeDestination(channel,value){
 channelName(channel);
 if(typeof value!=='string'||value!==value.trim()||value.length===0)
  throw Error('Invalid destination');
 if(channel==='telegram'){
  // A Telegram chat ID is not an API token or a username.
  if(!/^-?[1-9][0-9]{0,18}$/.test(value)||
     BigInt(value)<-9223372036854775808n||
     BigInt(value)>9223372036854775807n)
   throw Error('Invalid destination');
  return value;
 }
 // Conservative ASCII profile. Unicode/IDN addresses need a separately
 // reviewed policy; never silently transform the email local part.
 const parts=value.split('@');
 if(parts.length!==2)throw Error('Invalid destination');
 const [local,domain]=parts;
 if(local.length<1||local.length>64||local.startsWith('.')||
    local.endsWith('.')||local.includes('..')||
    !/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(local)||
    domain.length<4||domain.length>253||!domain.includes('.'))
  throw Error('Invalid destination');
 const labels=domain.split('.');
 if(labels.some(x=>x.length===0||x.length>63||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(x)))
  throw Error('Invalid destination');
 const normalized=local+'@'+domain.toLowerCase();
 if(Buffer.byteLength(normalized,'utf8')>254)throw Error('Invalid destination');
 return normalized;
}
function key32(value){
 if(!Buffer.isBuffer(value)||value.length!==KEY_BYTES||
    value.every(byte=>byte===0))
  throw Error('Dedicated 32-byte notification key required');
 return Buffer.from(value);
}
function createRecipientVault({encryptionKey,lookupKey}={}){
 const encryption=key32(encryptionKey),lookup=key32(lookupKey);
 if(crypto.timingSafeEqual(encryption,lookup))throw Error('Independent vault keys required');
 const associated=(userId,channel)=>
  Buffer.from(JSON.stringify(['mkm-recipient-aes-v1',id(userId),channelName(channel)]));
 function seal({userId,channel,destination}={}){
  const clean=normalizeDestination(channel,destination);
  const iv=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv('aes-256-gcm',encryption,iv);
  cipher.setAAD(associated(userId,channel));
  const encrypted=Buffer.concat([cipher.update(clean,'utf8'),cipher.final()]);
  const tag=cipher.getAuthTag();
  if(encrypted.length<1||encrypted.length>MAX_DESTINATION_BYTES)
   throw Error('Invalid destination length');
  const digest=crypto.createHmac('sha256',lookup)
    .update(JSON.stringify(['mkm-recipient-lookup-v1',channel,clean]))
    .digest('hex');
  return {destinationLookup:digest,destinationCiphertext:encrypted,
   destinationNonce:iv,destinationTag:tag};
 }
 // For a future authorized delivery adapter ONLY. Not used by the API.
 function open({userId,channel,ciphertext,nonce,tag}={}){
  channelName(channel);id(userId);
  if(!Buffer.isBuffer(ciphertext)||ciphertext.length<1||
     ciphertext.length>MAX_DESTINATION_BYTES||
     !Buffer.isBuffer(nonce)||nonce.length!==12||
     !Buffer.isBuffer(tag)||tag.length!==16)
   throw Error('Invalid encrypted destination');
  try{
   const decipher=crypto.createDecipheriv('aes-256-gcm',encryption,nonce);
   decipher.setAAD(associated(userId,channel));
   decipher.setAuthTag(tag);
   const raw=Buffer.concat([decipher.update(ciphertext),decipher.final()]);
   const value=raw.toString('utf8');
   if(!raw.equals(Buffer.from(value,'utf8'))||
      normalizeDestination(channel,value)!==value)
    throw Error('Invalid destination');
   return value;
  }catch{throw Error('Encrypted recipient cannot be authenticated');}
 }
 return Object.freeze({seal,open});
}
module.exports={createRecipientVault,normalizeDestination,channelName,id};
