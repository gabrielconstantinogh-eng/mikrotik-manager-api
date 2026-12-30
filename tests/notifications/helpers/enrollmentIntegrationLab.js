'use strict';
// Disposable network-none container only. No live provider, production
// entrypoint, JWT secret, or host socket is used.
const fs=require('node:fs'),os=require('node:os'),assert=require('node:assert/strict');
const {Pool}=require('pg');
const {createRecipientVault}=require('../../../src/modules/notifications/recipientVault');
const {createEnrollmentBroker}=require('../../../src/modules/notifications/runtime/enrollmentBroker');
const {createEnrollmentServer,createEnrollmentClient}=require('../../../src/modules/notifications/runtime/enrollmentTransport');
const {createTelegramPolling}=require('../../../src/modules/notifications/telegram/telegramPolling');
const {createWorkerContracts}=require('../../../src/modules/notifications/runtime/workerContracts');
const {createTelegramClient}=require('../../../src/modules/notifications/telegram/telegramClient');
const {createBrevoClient}=require('../../../src/modules/notifications/email/brevoClient');
const dir='/tmp/mkm-enrollment-integration',socketPath=dir+'/broker.sock';
const mode=process.argv[2],roles={broker:'mkm_notify_enroll',api:'mikrotik_manager',poll:'mkm_notify_poll',interactive:'mikrotik_manager',renewPrepare:'mikrotik_manager',renewConfirm:'mikrotik_manager',deny:'mkm_notify_email'};
function guard(){
 assert.equal(process.argv.length,3);assert.ok(Object.hasOwn(roles,mode));
 assert.equal(os.userInfo().username,roles[mode]);assert.ok(process.getuid()>0);
 assert.ok(fs.existsSync('/.dockerenv'));assert.equal(fs.readFileSync('/tmp/mkm-process-lab-marker','utf8'),'MKM_DISPOSABLE_PROCESS_LAB_V1\n');
 assert.equal(fs.readFileSync('/proc/net/route','utf8').trim().split('\n').length,1);
}
const vault=()=>createRecipientVault({encryptionKey:Buffer.alloc(32,17),lookupKey:Buffer.alloc(32,23)});
const token='12345:fixture_bot_not_a_real_token',key='fixture-brevo-not-a-real-key';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
function providers(){
 return {telegram:createTelegramClient({token,fetchImpl:async(url,opts)=>{
  const body=JSON.parse(opts.body);
  if(url.endsWith('/getMe'))return json({ok:true,result:{id:12345,is_bot:true,username:'fixture_bot'}});
  if(url.endsWith('/sendMessage')){
   assert.equal(body.chat_id,'987654321');
   const cmd=body.text.match(/\/confirm [1-9][0-9]* [A-Za-z0-9_-]{43}/)[0];
   fs.writeFileSync(dir+'/telegram-proof',cmd,{mode:0o640});
   return json({ok:true,result:{message_id:1,chat:{id:body.chat_id}}});
  }
  if(url.endsWith('/getUpdates')){
   if(!fs.existsSync(dir+'/telegram-proof'))return json({ok:true,result:[]});
   const text=fs.readFileSync(dir+'/telegram-proof','utf8');
   return json({ok:true,result:[{update_id:77001,message:{chat:{id:987654321,type:'private'},from:{id:987654321,is_bot:false},text}}].filter(x=>x.update_id>=(body.offset??0))});
  }
  throw Error('Unknown fixture endpoint');
 }}),brevo:createBrevoClient({apiKey:key,senderEmail:'sender@example.org',fetchImpl:async(url,opts)=>{
  assert.equal(url,'https://api.brevo.com/v3/smtp/email');
  const body=JSON.parse(opts.body);assert.ok(['integration@example.org','renewal@example.org'].includes(body.to[0].email));
  fs.writeFileSync(dir+'/email-proof',body.textContent.match(/[A-Za-z0-9_-]{43}/)[0],{mode:0o640});
  return json({messageId:'fixture-email'},201);
 }})};
}
async function main(){
 guard();
 if(mode==='deny'){
  await assert.rejects(createEnrollmentClient({socketPath}).request({actorUserId:'930001',sessionId:'930001',channel:'email',destination:'integration@example.org'}));
  console.log('MKM_ENROLLMENT_SOCKET_DENIED_OK');return;
 }
 const pool=new Pool({host:'/var/run/postgresql',database:'mikrotik_manager',user:roles[mode],password:'',port:5432,ssl:false,max:3,connectionTimeoutMillis:5000,statement_timeout:10000});
 pool.on('error',()=>{});
 try{
  const identity=(await pool.query('SELECT current_user AS role,inet_server_addr() IS NULL AS local')).rows[0];
  assert.equal(identity.role,roles[mode]);assert.equal(identity.local,true);
  if(mode==='broker'){
   const p=providers(),broker=createEnrollmentBroker({pool,vault:vault(),...p,botId:'12345'});
   const server=createEnrollmentServer({broker});
   await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,resolve);});
   fs.chmodSync(socketPath,0o660);console.log('MKM_ENROLLMENT_BROKER_READY');
   await new Promise(resolve=>process.once('SIGTERM',()=>server.close(resolve)));
   console.log('MKM_ENROLLMENT_BROKER_STOPPED');return;
  }
  if(mode==='poll'){
   const poll=createTelegramPolling({enabled:true,pool,telegram:providers().telegram,vault:vault(),botId:'12345',contracts:createWorkerContracts('telegram-poll')});
   const result=await poll.runOnce();assert.equal(result.status,'polled');assert.equal(result.verified,1);
   console.log('MKM_ENROLLMENT_TELEGRAM_POLL_OK');return;
  }
  if(mode==='interactive'){
   Object.assign(process.env,{DB_HOST:'/var/run/postgresql',DB_PORT:'5432',DB_NAME:'mikrotik_manager',DB_USER:'mikrotik_manager',DB_PASSWORD:'',JWT_ACCESS_TTL:'15m'});
  }
  const app=require('fastify')({logger:false});
  await app.register(require('@fastify/jwt'),{secret:mode==='interactive'?require('node:crypto').randomBytes(64).toString('hex'):'disposable-integration-only-'.repeat(4)});
  await app.register(require('@fastify/rate-limit'),{global:false});
  app.decorate('authenticate',async(req,reply)=>{
   try{
    await req.jwtVerify();
    const q=await pool.query('SELECT 1 FROM public.user_sessions s JOIN public.users u ON u.id=s.user_id WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>NOW() AND u.is_active',[req.user.sid,req.user.sub]);
    if(q.rowCount!==1)return reply.code(401).send();
   }catch{return reply.code(401).send();}
  });
  await app.register(require('../../../src/modules/notifications/notificationReadRoutes'),{pool});
  await app.register(require('../../../src/modules/notifications/notificationConfigRoutes'),{pool});
  await app.register(require('../../../src/modules/notifications/notificationEnrollmentRoutes'),{pool,broker:createEnrollmentClient({socketPath})});
  if(mode==='interactive'){
   // Dedicated test account and real auth routes; no production token.
   await app.register(require('../../../src/modules/auth/authRoutes'));
   await app.listen({host:'127.0.0.1',port:13001});
   console.log('MKM_INTERACTIVE_API_READY');
   await new Promise(resolve=>process.once('SIGTERM',resolve));
   await app.close();return;
  }
  const headers={authorization:'Bearer '+app.jwt.sign({sub:'930001',sid:'930001'})};
  const other={authorization:'Bearer '+app.jwt.sign({sub:'930002',sid:'930002'})};
  async function call(method,url,payload,status=200,h=headers){
   const res=await app.inject({method,url,headers:h,...(payload===undefined?{}:{payload})});
   assert.equal(res.statusCode,status,method+' '+url+' returned '+res.statusCode);
   const body=res.json();assert.ok(!JSON.stringify(body).includes('destination_ciphertext'));assert.ok(!JSON.stringify(body).includes('challenge_hash'));
   return body;
  }
  try{
   if(mode==='renewPrepare'){
    const result=await call('POST','/notifications/enrollment',{channel:'email',destination:'renewal@example.org'},202);
    assert.equal(result.status,'challenge_sent');
    const path='/notifications/recipients/'+result.recipientId;
    await call('POST',path+'/renew',{channel:'email'},404);
    await call('POST',path+'/renew',{channel:'email'},404,other);
    assert.equal((await call('GET','/notifications/recipients')).items.find(r=>r.id===result.recipientId).status,'pending');
    console.log('MKM_ENROLLMENT_EARLY_RENEW_DENIED_OK');
    return;
   }
   if(mode==='renewConfirm'){
    const row=(await call('GET','/notifications/recipients')).items.find(r=>r.channel==='email'&&r.status==='pending');
    assert.ok(row);
    const path='/notifications/recipients/'+row.id;
    const old=fs.readFileSync(dir+'/email-proof','utf8');
    await call('POST',path+'/confirm-email',{challenge:old},404);
    const renewed=await call('POST',path+'/renew',{channel:'email'},202);
    assert.equal(renewed.status,'challenge_sent');assert.equal(renewed.recipientId,row.id);
    const fresh=fs.readFileSync(dir+'/email-proof','utf8');assert.notEqual(fresh,old);
    await call('POST',path+'/confirm-email',{challenge:old},404);
    await call('POST',path+'/confirm-email',{challenge:fresh});
    await call('POST',path+'/confirm-email',{challenge:fresh},404);
    await call('POST',path+'/renew',{channel:'email'},404);
    await call('DELETE',path);
    await call('POST','/notifications/enrollment',{channel:'email',destination:'renewal@example.org'},409);
    console.log('MKM_ENROLLMENT_RENEWAL_AND_REVOKE_POLICY_OK');return;
   }
   assert.equal((await app.inject('/notifications/recipients')).statusCode,401);
   const email=await call('POST','/notifications/enrollment',{channel:'email',destination:'integration@example.org'},202);
   assert.equal(email.status,'challenge_sent');assert.equal(Object.hasOwn(email,'challenge'),false);
   const code=fs.readFileSync(dir+'/email-proof','utf8');
   const path='/notifications/recipients/'+email.recipientId;
   await call('POST',path+'/confirm-email',{challenge:code},404,other);
   await call('POST',path+'/confirm-email',{challenge:code});
   await call('PATCH',path+'/state',{enabled:true});
   await call('PUT',path+'/equipments/930001');
   await call('PUT',path+'/preferences',{urgentEnabled:true,digestEnabled:true,sendEmpty:false,localTime:'18:00',timezone:'UTC'});
   assert.equal((await call('GET',path+'/preferences')).digest_enabled,true);
   assert.equal((await call('GET',path+'/equipments')).items[0].granted,true);
   await call('GET',path+'/history');await call('GET',path+'/digests');
   await call('DELETE',path+'/equipments/930001');await call('DELETE',path);
   const tg=await call('POST','/notifications/enrollment',{channel:'telegram',destination:'987654321'},202);
   assert.equal(tg.status,'challenge_sent');
   assert.equal((await call('GET','/notifications/recipients',undefined,200,other)).items.length,0);
   console.log('MKM_ENROLLMENT_HTTP_LIFECYCLE_OK');
  }finally{await app.close();}
 }finally{await pool.end();}
}
main().catch(e=>{console.error('MKM_ENROLLMENT_INTEGRATION_FAILED',e.name,e.code??'',e.message?.startsWith('GET ')||e.message?.startsWith('POST ')||e.message?.startsWith('PUT ')||e.message?.startsWith('PATCH ')||e.message?.startsWith('DELETE ')?e.message:'');process.exitCode=1;});
