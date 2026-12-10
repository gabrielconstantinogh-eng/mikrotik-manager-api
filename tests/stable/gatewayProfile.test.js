'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {deploymentProfile}=require('../../src/config/deploymentProfile');
const {validateTarget}=require('../../src/modules/gateway/gatewayTransportRepository');
const {databaseConfig,activationFd,createRuntimeNetwork}=require('../../src/modules/gateway/gatewayRuntime');
const {encodeRequest,parseRequest}=require('../../src/modules/gateway/gatewayGuardProtocol');
const {createKernelGuard}=require('../../src/modules/gateway/gatewayKernelGuard');
const p=deploymentProfile('primary');
const hub=Buffer.alloc(32,1).toString('base64');
const peer=Buffer.alloc(32,2).toString('base64');
const target={id:'7',equipmentId:'3',reservationId:'4',host:'10.11.0.4',port:8291,protocol:'winbox',wgPublicKey:peer,sshFingerprint:null,deadlineAt:new Date(Date.now()+60000).toISOString()};
const route=JSON.stringify([{dst:target.host,dev:p.hub,prefsrc:p.source}]);
test('primary broker selects only its database and socket',()=>{
 const env={MKM_DEPLOYMENT_PROFILE:'primary',MKM_GATEWAY_DB_NAME:p.database,MKM_GATEWAY_DB_PORT:String(p.dbPort)};
 assert.equal(databaseConfig(env).user,p.transportRole);
 assert.throws(()=>databaseConfig({...env,MKM_GATEWAY_DB_NAME:'mkm_routeros_lab'}));
 assert.throws(()=>databaseConfig({...env,MKM_GATEWAY_DB_PORT:'55432'}));
 assert.throws(()=>databaseConfig({...env,MKM_DEPLOYMENT_PROFILE:undefined}));
 assert.equal(activationFd({...env,LISTEN_PID:'42',LISTEN_FDS:'1',LISTEN_FDNAMES:'gateway'},42,path=>{
  assert.equal(path,p.brokerSocket);return {uid:0,mode:0o140660,isSocket:()=>true};
 }),3);
});
test('primary target and guard protocol reject cross-profile addresses',()=>{
 assert.equal(validateTarget(target,'primary').host,target.host);
 assert.throws(()=>validateTarget(target));
 assert.throws(()=>validateTarget({...target,host:'10.10.0.4'},'primary'));
 const frame=Buffer.from(encodeRequest(target,'primary'));
 assert.deepEqual(parseRequest(frame,'primary'),{host:target.host,wgPublicKey:peer});
 assert.throws(()=>parseRequest(frame,'lab'));
});
test('primary runtime and kernel guard require matching routes and hub',async()=>{
 const guard=createKernelGuard({profile:'primary',hubPublicKey:hub,stat:path=>{
  assert.ok(['/proc/self/ns/net',p.namespaceHandle].includes(path));return {dev:1,ino:2};
 },run:async(file,args)=>{
  if(file.endsWith('/ip'))return route;
  if(args[1]==='interfaces')return p.hub;
  assert.equal(args[1],p.hub);
  if(args[2]==='public-key')return hub;
  if(args[2]==='allowed-ips')return peer+' '+target.host+'/32';
  throw Error('unexpected command');
 }});
 assert.equal(await guard.verifyPeer(target),true);
 assert.equal(await guard.verifyPeer({...target,host:'10.10.0.4'}),false);
 const network=createRuntimeNetwork({profile:'primary',guard,checkNamespace:()=>{},route:async()=>route,connect:opts=>opts});
 assert.equal(await network.verifyPeer(target),true);
 assert.equal(network.dial(target).localAddress,p.source);
 assert.throws(()=>network.dial({...target,host:'10.10.0.4'}));
 assert.equal(await createRuntimeNetwork({profile:'primary',guard,checkNamespace:()=>{},route:async()=>route.replace(p.hub,'mkm-hub')}).verifyPeer(target),false);
});
