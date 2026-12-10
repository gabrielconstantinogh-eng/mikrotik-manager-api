'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {deploymentProfile}=require('../../src/config/deploymentProfile');
const {destination,parseRequest,connectMonitorTunnel}=require('../../src/integrations/routeros/monitorTunnel');
const {createAuthorization}=require('../../src/modules/wireguard/monitorBroker');
const {RouterOSRestClient}=require('../../src/integrations/routeros/routerosRestClient');
const {createCertificateSigner}=require('../../src/modules/certificates/certificateSigner');
const {buildIdentityArgs,loadSshFiles}=require('../../src/modules/maintenance/maintenanceSsh');
const {requestShape}=require('../../src/modules/maintenance/enrollmentProbeProtocol');
const {removeFiles}=require('../../src/modules/maintenance/maintenanceKeyGc');
const p=deploymentProfile('primary');
test('primary REST destination and socket reject lab configuration',()=>{
 assert.deepEqual(destination('4','10.11.0.4','primary'),{id:'4',host:'10.11.0.4'});
 assert.deepEqual(parseRequest('MKMA1 4 10.11.0.4\n','primary'),{id:'4',host:'10.11.0.4',activation:true});
 assert.throws(()=>parseRequest('MKM1 4 10.10.0.4\n','primary'));
 assert.throws(()=>connectMonitorTunnel({id:'4',host:'10.11.0.4',profile:'primary',path:deploymentProfile('lab').monitorSocket}));
 const c={host:'10.11.0.4',username:'mkm-monitor',password:'fixture',equipmentId:'4',transport:'isolated',profile:'primary'};
 assert.doesNotThrow(()=>new RouterOSRestClient(c,{ca:Buffer.from('fixture')}));
 assert.throws(()=>new RouterOSRestClient({...c,host:'10.10.0.4'},{ca:Buffer.from('fixture')}));
});
test('primary monitor authorizes only its own addresses before SQL',async()=>{
 let calls=0;
 const authorize=createAuthorization({query:async()=>{calls++;return {rowCount:1};}},{profile:'primary'});
 assert.equal(await authorize({id:'4',host:'10.10.0.4'}),false);
 assert.equal(calls,0);
 assert.equal(await authorize({id:'4',host:'10.11.0.4'}),true);
 assert.equal(calls,1);
});
test('primary signer rejects foreign CA paths before file access',()=>{
 assert.throws(()=>createCertificateSigner({profile:'primary',caCertPath:'/tmp/lab.crt',caKeyPath:'/tmp/lab.key',caFingerprint:'a'.repeat(64)}),{code:'INVALID_CA_CONFIG'});
});
test('primary SSH uses its hub and rejects foreign key directory and enrollment target',async()=>{
 const files={identity:p.maintenanceKeys+'/4/id_ed25519',knownHosts:p.maintenanceKeys+'/4/known_hosts'};
 const args=buildIdentityArgs('10.11.0.4',files,'primary');
 assert.equal(args[args.indexOf('-b')+1],p.source);
 assert.ok(args.includes('StrictHostKeyChecking=yes'));
 assert.ok(args.includes('PasswordAuthentication=no'));
 assert.throws(()=>buildIdentityArgs('10.10.0.4',files,'primary'));
 assert.throws(()=>loadSshFiles('/tmp/lab','4','10.11.0.4','SHA256:'+'A'.repeat(43),'primary'));
 assert.throws(()=>requestShape({op:'scan',id:'4',host:'10.10.0.4'},'primary'));
 await assert.rejects(removeFiles('/tmp/lab',{id:'4',host:'10.11.0.4',wg_key:Buffer.alloc(32,1).toString('base64'),automatic:true,public_key:null,pin:null},{gid:1,profile:'primary'}),/GC_PATH/);
});
