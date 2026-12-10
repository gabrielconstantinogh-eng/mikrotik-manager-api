const {createHash}=require('node:crypto');
function publicKey(text){
 const m=/^ssh-ed25519 ([A-Za-z0-9+/]{68})(?: [^\r\n]*)?\n?$/.exec(text);
 if(!m)throw Error('INVALID_ENROLLMENT_KEY');
 const b=Buffer.from(m[1],'base64');
 if(b.length!==51||b.toString('base64')!==m[1]||b.readUInt32BE(0)!==11||b.subarray(4,15).toString()!=='ssh-ed25519'||b.readUInt32BE(15)!==32||b.subarray(19).every(x=>x===0))throw Error('INVALID_ENROLLMENT_KEY');
 return 'ssh-ed25519 '+m[1];
}
function fingerprint(line,host){
 const m=/^([^\s]+) ssh-rsa ([A-Za-z0-9+/]+={0,2})\n?$/.exec(line);
 if(!m||m[1]!==host||line.length>4096)throw Error('INVALID_HOST_KEY');
 const b=Buffer.from(m[2],'base64');
 if(b.toString('base64')!==m[2]||b.length<11||b.readUInt32BE(0)!==7||b.subarray(4,11).toString()!=='ssh-rsa')throw Error('INVALID_HOST_KEY');
 return 'SHA256:'+createHash('sha256').update(b).digest('base64').replace(/=+$/,'');
}
function assertPeer(peers,expected,host,overlaps){
 const ips=peers.get(expected);
 if(!ips||ips.length!==1||ips[0]!==host+'/32'||[...peers].some(([k,allowed])=>k!==expected&&allowed.some(a=>overlaps(a,host))))throw Error('UNVERIFIED_TUNNEL');
}
module.exports={publicKey,fingerprint,assertPeer};
