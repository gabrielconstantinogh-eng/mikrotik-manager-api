'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {createRecipientVault,normalizeDestination}=
 require('../../src/modules/notifications/recipientVault');
const enc=Buffer.alloc(32,0x33),lookup=Buffer.alloc(32,0x55);
const vault=createRecipientVault({encryptionKey:enc,lookupKey:lookup});
test('email vault encrypts with fresh nonce, stable keyed lookup and authenticated context',()=>{
 const one=vault.seal({userId:'1',channel:'email',destination:'Team@Example.COM'});
 const two=vault.seal({userId:'1',channel:'email',destination:'Team@example.com'});
 assert.equal(one.destinationLookup,two.destinationLookup);
 assert.notDeepEqual(one.destinationNonce,two.destinationNonce);
 assert.notDeepEqual(one.destinationCiphertext.toString('hex')+one.destinationTag.toString('hex'),
  two.destinationCiphertext.toString('hex')+two.destinationTag.toString('hex'));
 assert.match(one.destinationLookup,/^[a-f0-9]{64}$/);
 assert.equal(vault.open({userId:'1',channel:'email',
  ciphertext:one.destinationCiphertext,nonce:one.destinationNonce,
  tag:one.destinationTag}),'Team@example.com');
 assert.equal(JSON.stringify(one).includes('Team@example.com'),false);
});
test('Telegram accepts signed canonical chat ID, never bot credentials or username',()=>{
 const item=vault.seal({userId:'2',channel:'telegram',destination:'-10012345678'});
 assert.equal(vault.open({userId:'2',channel:'telegram',
  ciphertext:item.destinationCiphertext,nonce:item.destinationNonce,
  tag:item.destinationTag}),'-10012345678');
 for(const value of ['@group','123:bot_token','-0','0001','+1','99999999999999999999'])
  assert.throws(()=>normalizeDestination('telegram',value),/Invalid destination/);
});
test('tampering, cross-user and cross-channel decryption fail closed',()=>{
 const a=vault.seal({userId:'1',channel:'email',destination:'me@example.com'});
 const params={userId:'1',channel:'email',ciphertext:a.destinationCiphertext,
  nonce:a.destinationNonce,tag:a.destinationTag};
 for(const override of [{userId:'2'},{channel:'telegram'},
  {tag:Buffer.alloc(16)},{ciphertext:Buffer.from('x')}])
  assert.throws(()=>vault.open({...params,...override}),/cannot be authenticated/);
});
test('separate 32-byte encryption and lookup secrets are mandatory',()=>{
 for(const values of [
  {encryptionKey:Buffer.alloc(8),lookupKey:lookup},
  {encryptionKey:enc,lookupKey:Buffer.alloc(16)},
  {encryptionKey:enc,lookupKey:enc},
  {encryptionKey:Buffer.alloc(32),lookupKey:lookup}
 ]) assert.throws(()=>createRecipientVault(values),/key/i);
});
test('rejects malformed, ambiguous, internationalized and CRLF destinations',()=>{
 for(const value of ['a@localhost',' a@example.com','a@example.com\n',
  'a@@example.com','a..b@example.com','.a@example.com','a@-bad.example',
  'a@example..com','a@exämple.com','\"a\"@example.com']){
  assert.throws(()=>normalizeDestination('email',value),/Invalid destination/);
 }
 assert.equal(normalizeDestination('email','Alice@EXAMPLE.ORG'),'Alice@example.org');
});
test('nonce and GCM tag are required; no plaintext return from seal',()=>{
 const sealed=vault.seal({userId:'1',channel:'email',destination:'x@example.com'});
 assert.equal(sealed.destinationNonce.length,12);
 assert.equal(sealed.destinationTag.length,16);
 assert.equal(Object.keys(sealed).length,4);
 assert.throws(()=>vault.open({userId:'1',channel:'email',
  ciphertext:sealed.destinationCiphertext,nonce:Buffer.alloc(1),
  tag:sealed.destinationTag}),/Invalid encrypted destination/);
});
