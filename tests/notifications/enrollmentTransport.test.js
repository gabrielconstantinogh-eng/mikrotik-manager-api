'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createEnrollmentClient,createEnrollmentServer}=require('../../src/modules/notifications/runtime/enrollmentTransport');
test('Unix transport projects response, rejects injected keys and renews',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mkm-enroll-'));const socketPath=path.join(dir,'broker.sock');
 const calls=[];const server=createEnrollmentServer({broker:{request:async a=>{calls.push(a);return {status:'challenge_sent',recipientId:'5',challenge:'secret'};}}});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,resolve);});
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});});
 const client=createEnrollmentClient({socketPath});
 assert.deepEqual(await client.request({actorUserId:'1',sessionId:'2',channel:'email',destination:'fixture@example.org'}),{status:'challenge_sent',recipientId:'5'});
 assert.deepEqual(await client.request({actorUserId:'1',sessionId:'2',channel:'email',recipientId:'5'}),{status:'challenge_sent',recipientId:'5'});
 assert.throws(()=>client.request({actorUserId:'1',sessionId:'2',channel:'email',recipientId:'5',challenge:'secret'}));
 assert.equal(calls.length,2);assert.equal(calls[1].recipientId,'5');
});
test('missing socket fails closed',async()=>{
 const client=createEnrollmentClient({socketPath:'/nonexistent-mkm-fixture/broker.sock'});
 await assert.rejects(client.request({actorUserId:'1',sessionId:'2',channel:'telegram',destination:'123'}),/transport unavailable/);
});
