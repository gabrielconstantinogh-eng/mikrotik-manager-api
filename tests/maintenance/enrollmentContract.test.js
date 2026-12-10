const {test}=require('node:test');const assert=require('node:assert/strict');
const {publicKey,fingerprint,assertPeer}=require('../../src/modules/maintenance/enrollmentContract');
const b=Buffer.alloc(51);b.writeUInt32BE(11);b.write('ssh-ed25519',4);b.writeUInt32BE(32,15);b.fill(7,19);
const pub='ssh-ed25519 '+b.toString('base64');
test('OpenSSH public key is canonical, no comments or private contents',()=>{assert.equal(publicKey(pub+' mkm-1\n'),pub);for(const x of ['PRIVATE KEY',pub+'\n'+pub,'ssh-ed25519 '+Buffer.alloc(51).toString('base64')])assert.throws(()=>publicKey(x));});
test('RSA pin binds exact host and refuses multiple lines',()=>{const b=Buffer.alloc(32,1);b.writeUInt32BE(7);b.write('ssh-rsa',4);const row='10.10.0.4 ssh-rsa '+b.toString('base64');assert.match(fingerprint(row,'10.10.0.4'),/^SHA256:[A-Za-z0-9+/]{43}$/);assert.throws(()=>fingerprint(row,'10.10.0.5'));assert.throws(()=>fingerprint(row+'\n'+row,'10.10.0.4'));});
test('authenticated peer must own exact exclusive /32',()=>{const overlaps=(a,h)=>a===h+'/32'||a==='10.10.0.0/24';assert.doesNotThrow(()=>assertPeer(new Map([['key',['10.10.0.4/32']]]),'key','10.10.0.4',overlaps));for(const m of [new Map(),new Map([['key',['10.10.0.0/24']]]),new Map([['key',['10.10.0.4/32']],['other',['10.10.0.0/24']]])])assert.throws(()=>assertPeer(m,'key','10.10.0.4',overlaps));});
