const {test}=require('node:test');
const assert=require('node:assert/strict');
const {configure}=require('../../deploy/stable/configure-primary-verifier');
const key=Buffer.alloc(32,1).toString('base64');
const source='EQUIPMENT_ENCRYPTION_KEY='+key+'\nJWT_SECRET=never-copy\n';
const target='MKM_DEPLOYMENT_PROFILE=primary\nMKM_VERIFY_DB_NAME=mikrotik_manager\nMKM_RENEWAL_VERIFY_ENABLED=1\n';
test('copies only required AES key and is idempotent',()=>{
 const result=configure(source,target);
 assert.equal(result,target+'EQUIPMENT_ENCRYPTION_KEY='+key+'\n');
 assert.equal(configure(source,result),null);
});
test('rejects invalid key, wrong profile, mismatch and duplicate definitions',()=>{
 assert.throws(()=>configure('EQUIPMENT_ENCRYPTION_KEY=bad',target),/INVALID_SOURCE_KEY/);
 assert.throws(()=>configure(source,target.replace('primary','lab')),/WRONG_VERIFIER_PROFILE/);
 assert.throws(()=>configure(source,target+'EQUIPMENT_ENCRYPTION_KEY='+Buffer.alloc(32,2).toString('base64')),/VERIFIER_KEY_MISMATCH/);
 assert.throws(()=>configure(source,target+'EQUIPMENT_ENCRYPTION_KEY='+key+'\nEQUIPMENT_ENCRYPTION_KEY='+key),/DUPLICATE_VERIFIER_KEY/);
});
