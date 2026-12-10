const {isIP}=require('node:net');
function id(v){if(typeof v!=='string'||! /^[1-9][0-9]{0,18}$/.test(v)||BigInt(v)>9223372036854775807n)throw Error('INVALID_ID');return v;}
function key(v){if(typeof v!=='string'||! /^[A-Za-z0-9+/]{43}=$/.test(v)||Buffer.from(v,'base64').toString('base64')!==v||Buffer.from(v,'base64').every(b=>b===0))throw Error('INVALID_PUBLIC_KEY');return v;}
const {profileAddress}=require('../../config/deploymentProfile');
function host(v,profile='lab'){try{return profileAddress(profile,v);}catch{throw Error('INVALID_ADDRESS');}}
function ipv4(v){return v.split('.').reduce((n,b)=>n*256+Number(b),0);}
function overlap(cidr,h){const [ip,mask,...extra]=cidr.split('/');const family=isIP(ip);if(extra.length||!family||! /^\d{1,3}$/.test(mask||'')||Number(mask)>(family===4?32:128))throw Error('INVALID_ALLOWED_IPS');if(family!==4)return false;const size=2**(32-Number(mask));return Math.floor(ipv4(ip)/size)===Math.floor(ipv4(h)/size);}
function assertAbsent(raw,peer,address,profile='lab'){
 key(peer);host(address,profile);if(typeof raw!=='string'||raw.length>1048576)throw Error('INVALID_PEERS');
 const seen=new Set();
 for(const line of raw.trim().split(/\r?\n/).filter(Boolean)){
  const [k,...ips]=line.trim().split(/\s+/);key(k);if(seen.has(k)||!ips.length)throw Error('INVALID_PEERS');seen.add(k);
  if(k===peer)throw Error('PEER_STILL_PRESENT');
  const allowed=ips.join(' ').split(/[\s,]+/).filter(Boolean);if(!allowed.length)throw Error('INVALID_ALLOWED_IPS');
  if(allowed.length===1&&allowed[0]==='(none)')continue;
  for(const cidr of allowed)if(overlap(cidr,address))throw Error('ADDRESS_STILL_ROUTED');
 }
}
async function releaseAbandoned({reservationId,actorId,readTarget,inspect,release,now=Date.now}){
 const r=id(reservationId),a=id(actorId);const target=await readTarget(r);
 if(!target||target.id!==r||target.state!=='retired'||target.activated!==false||target.isolated!==true||target.pool_was_enabled!==true)throw Error('RELEASE_NOT_ELIGIBLE');
 key(target.public_key);host(target.host);const checkedAt=new Date(now()).toISOString();
 assertAbsent(await inspect(),target.public_key,target.host);
 return release(r,a,checkedAt);
}
module.exports={id,key,host,assertAbsent,releaseAbandoned};
