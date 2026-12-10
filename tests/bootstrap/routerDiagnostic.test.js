const {test}=require('node:test');
const assert=require('node:assert/strict');
const {generateRouterScript}=require('../../src/modules/bootstrap/routerScript');
const {issueToken}=require('../../src/modules/provisioning/provisioningValidation');
function script(enrollment){return generateRouterScript({id:'42',address:'10.10.0.4',activation_token:issueToken().token},{origin:'https://example.org',endpoint:'192.0.2.20',hubPublicKey:Buffer.alloc(32,1).toString('base64'),delivery:true,enrollment},issueToken().token,issueToken().token);}
test('diagnostic phases precede the operations they identify',()=>{
 const s=script(true);
 const sequence=[':local mkStage "TLS_CSR"','/certificate create-certificate-request',':set mkStage "TLS_ISSUE"','8787/certificate',':set mkStage "TLS_IMPORT"','/certificate import',':set mkStage "REST_SETUP"','/ip service set www-ssl',':set mkStage "SSH_KEY"','8787/maintenance-key',':set mkStage "SSH_SETUP"','/user ssh-keys import',':set mkStage "REST_REPORT"','8787/rest-report'];
 let previous=-1;for(const value of sequence){const i=s.indexOf(value);assert.ok(i>previous,value);previous=i;}
});
test('diagnostic is a fixed stage identifier and keeps fail-closed cleanup',()=>{
 const s=script(true);const i=s.indexOf(':error ("MKM: falha na etapa " . $mkStage');assert.ok(i>0);
 const cleanup=s.slice(s.lastIndexOf('} on-error={',i),i);
 for(const part of ['/ip service disable ssh','/ip service disable www-ssl','/user disable','/interface wireguard disable'])assert.ok(cleanup.includes(part),part);
 assert.ok(!s.includes('configuracao REST incompleta'));
 assert.ok(!s.includes(':error $mkPassword'));
});
test('disabled SSH enrollment emits no SSH stage or endpoint',()=>{
 const s=script(false);assert.ok(!s.includes('"SSH_KEY"'));assert.ok(!s.includes('"SSH_SETUP"'));assert.ok(!s.includes('/maintenance-key'));assert.ok(s.includes('"REST_REPORT"'));
});
