'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {issueToken}=require('../../src/modules/provisioning/provisioningValidation');
const {generateRouterScript,bootstrapConfig}=require('../../src/modules/bootstrap/routerScript');
const {createProofService}=require('../../src/modules/bootstrap/bootstrapService');
const {createDeliveryService}=require('../../src/modules/bootstrap/certificateDelivery');
const {createEnrollmentProof}=require('../../src/modules/maintenance/enrollmentProof');
const {assertBootstrapNamespace}=require('../../src/modules/bootstrap/bootstrapRuntime');
test('primary full script uses only primary hub and preserves protections',()=>{
 const config={...bootstrapConfig({MKM_DEPLOYMENT_PROFILE:'primary',MKM_BOOTSTRAP_HTTPS_ORIGIN:'https://example.org',MKM_BOOTSTRAP_HUB_ENDPOINT:'192.0.2.20',MKM_BOOTSTRAP_HUB_PUBLIC_KEY:Buffer.alloc(32,1).toString('base64')}),delivery:true,enrollment:true,winbox:true,sshHumanPassword:true};
 const row={id:'42',address:'10.11.0.4',activation_token:issueToken().token};
 const script=generateRouterScript(row,config,issueToken().token,issueToken().token);
 for(const fragment of ['endpoint-port=51822','allowed-address=10.11.0.1/32','10.11.0.0/24','http://10.11.0.1:8787/proof','http://10.11.0.1:8787/certificate','http://10.11.0.1:8787/maintenance-key','http://10.11.0.1:8787/rest-report','src-address=10.11.0.1/32','dst-port=8291','check-certificate=yes','nao sobrescrever'])assert.ok(script.includes(fragment),fragment);
 assert.ok(!script.includes('10.10.0.'));
 assert.ok(!script.includes('51821'));
 assert.throws(()=>generateRouterScript({...row,address:'10.10.0.4'},config,issueToken().token,issueToken().token));
});
test('primary proof, delivery and enrollment reject lab source before SQL',async()=>{
 const pool={query:async()=>{throw Error('unexpected SQL');}};
 const body={id:'42',proofToken:issueToken().token,fingerprint:'a'.repeat(64)};
 for(const fn of [createProofService(pool,{profile:'primary'}),createDeliveryService(pool,{profile:'primary'}).report,createEnrollmentProof(pool,{profile:'primary'})])
  await assert.rejects(fn(body,'10.10.0.4'),e=>e.statusCode===403);
 const prove=createProofService({query:async(sql,args)=>{assert.equal(args[1],'10.11.0.4');return {rows:[{proven:true}]};}},{profile:'primary'});
 assert.deepEqual(await prove(body,'10.11.0.4'),{status:'tunnel_proven'});
});
test('primary proof checks its own namespace',()=>{
 const calls=[];
 assertBootstrapNamespace(p=>{calls.push(p);return {dev:1,ino:2};},'primary');
 assert.deepEqual(calls,['/proc/self/ns/net','/run/mkm-primary-bootstrap-netns']);
 assert.throws(()=>assertBootstrapNamespace(p=>({dev:1,ino:p.startsWith('/proc')?2:3}),'primary'),{code:'INVALID_NAMESPACE'});
});
