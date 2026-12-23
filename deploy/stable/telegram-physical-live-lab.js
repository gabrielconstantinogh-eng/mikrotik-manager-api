'use strict';
// Manual, opt-in integration exercise. Never imported by the application.
const {Pool}=require('pg');
const {randomBytes}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
const assert=require('node:assert/strict');
const physicalSource=require('./telegram-physical-source');
const {createPhysicalEventBridge}=require('./telegram-physical-event-bridge');
const {createTelegramClient}=require('../../src/modules/notifications/telegram/telegramClient');
const {createRecipientVault}=require('../../src/modules/notifications/recipientVault');
const {createTelegramEnrollmentService}=require('../../src/modules/notifications/telegram/telegramEnrollmentService');
const {createTelegramPolling}=require('../../src/modules/notifications/telegram/telegramPolling');
const {changeRecipientState}=require('../../src/modules/notifications/recipientStateService');
const {createTelegramDeliveryAdapter}=require('../../src/modules/notifications/telegram/telegramDeliveryAdapter');
const {createNotificationWorker}=require('../../src/modules/notifications/notificationDeliveryWorker');
const repo=require('../../src/modules/notifications/notificationOutboxRepository');
let stage='guard',pool;
async function tx(work){
 const c=await pool.connect();
 try{await c.query('BEGIN');const r=await work(c);await c.query('COMMIT');return r;}
 catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
async function main(){
 const socket=process.env.MKM_TELEGRAM_LAB_SOCKET;
 assert.match(socket??'',/^\/tmp\/mkm-telegram-socket\.[A-Za-z0-9]+\/pg$/);
 assert.ok(process.env.MKM_TELEGRAM_LAB_PASSWORD);
 pool=new Pool({host:socket,port:5432,user:'postgres',database:'mikrotik_manager',
  password:process.env.MKM_TELEGRAM_LAB_PASSWORD,connectionTimeoutMillis:5000,
  statement_timeout:10000,max:3});
 const guard=await pool.query(`
 SELECT current_database() AS db,
 (SELECT count(*)::int FROM public.schema_migrations WHERE version='043_telegram_update_receipts.sql') AS migration,
 (SELECT count(*)::int FROM public.users) AS users,
 (SELECT count(*)::int FROM public.equipments) AS equipments,
 (SELECT count(*)::int FROM public.notification_outbox) AS jobs
 `);
 assert.deepEqual(guard.rows[0],{db:'mikrotik_manager',migration:1,users:0,equipments:0,jobs:0});
 stage='physical_preflight';
 await physicalSource.baseline();
 console.log('OK: LAB-MIKROTIK #4 online, sem incidentes, origem somente leitura.');
 stage='bot_identity';
 const telegram=createTelegramClient({token:process.env.TELEGRAM_BOT_TOKEN});
 delete process.env.TELEGRAM_BOT_TOKEN;
 const me=await telegram.getMe();
 assert.equal(me.username.toLowerCase(),'mikrotikmanageralertsbot');
 assert.ok(me.id);
 console.log('OK: identidade do bot validada.');
 stage='chat_discovery';
 const nonce='/start lab_'+randomBytes(12).toString('hex');
 console.log('Envie ao bot exatamente este comando (não é o desafio de confirmação):');
 console.log(nonce);
 let chatId,offset;
 const discoveryDeadline=Date.now()+180000;
 while(Date.now()<discoveryDeadline&&!chatId){
  const updates=await telegram.getUpdates({offset,timeout:10});
  for(const u of updates){
   assert.ok(Number.isSafeInteger(u.update_id)&&u.update_id>=0&&u.update_id<Number.MAX_SAFE_INTEGER);
   offset=Math.max(offset??0,u.update_id+1);
   const m=u.message;
   if(m?.text===nonce&&m.chat?.type==='private'&&m.from?.is_bot===false&&
      !m.forward_origin&&Number.isSafeInteger(m.chat.id)&&m.chat.id>0&&m.from.id===m.chat.id){
    chatId=String(m.chat.id);break;
   }
  }
 }
 assert.ok(chatId);
 console.log('OK: conversa privada identificada.');
 stage='enrollment';
 const vault=createRecipientVault({encryptionKey:randomBytes(32),lookupKey:randomBytes(32)});
 const user=(await pool.query("INSERT INTO public.users(username,password_hash) VALUES('telegram-lab','fixture-not-real') RETURNING id::text")).rows[0].id;
 const enrollment=createTelegramEnrollmentService({pool,vault,telegram});
 const enrolled=await enrollment.enroll({actorUserId:user,chatId});
 assert.equal(enrolled.status,'challenge_sent');
 const recipientId=enrolled.recipientId;
 console.log('OK: desafio enviado. Copie e envie o comando /confirm recebido no bot.');
 stage='confirmation';
 const poller=createTelegramPolling({enabled:true,pool,telegram,vault,botId:me.id});
 const deadline=Date.now()+540000;
 let verified=false;
 while(Date.now()<deadline){
  const result=await poller.runOnce();
  if(result.status==='identity_mismatch')throw Error('Identity mismatch');
  const row=(await pool.query('SELECT status,enabled FROM public.notification_recipients WHERE id=$1',[recipientId])).rows[0];
  if(row.status==='verified'){assert.equal(row.enabled,false);verified=true;break;}
  if(result.status==='backoff')await sleep(Math.min(result.retryAfterSeconds,30)*1000);
 }
 assert.ok(verified);
 console.log('OK: desafio confirmado por long polling; alertas ainda desativados.');
 stage='enable';
 assert.equal((await tx(c=>changeRecipientState(c,{actorUserId:user,recipientId,operation:'enable'}))).status,'updated');
 console.log('OK: destinatário habilitado no laboratório.');
 stage='physical_fixture';
 const eq=await tx(async c=>{
  const eq=(await c.query("INSERT INTO public.equipments(name,host,username) VALUES('LAB-MIKROTIK espelho de teste','192.0.2.43','fixture') RETURNING id::text")).rows[0].id;
  await c.query(`INSERT INTO public.monitoring_settings(equipment_id,enabled,
   password_ciphertext,password_nonce,password_auth_tag,status,last_check_at)
   VALUES($1,TRUE,$2,$3,$4,'online',statement_timestamp())`,
   [eq,Buffer.from([1]),Buffer.alloc(12),Buffer.alloc(16)]);
  return eq;
 });
 const deliver=createTelegramDeliveryAdapter({db:pool,vault,telegram:{
  sendMessage:args=>telegram.sendMessage({...args,text:
   '🧪 TESTE FÍSICO — LAB-MIKROTIK (origem #4)\n\n'+args.text})
 }});
 const worker=createNotificationWorker({enabled:true,channel:'telegram',deliver,
  repository:{claimNext:args=>repo.claimNext(pool,args),
   acknowledge:args=>repo.acknowledge(pool,args),reject:args=>repo.reject(pool,args)}});
 async function confirmDelivery(intent){
  assert.equal((await worker.runOnce()).status,'delivered');
  const job=(await pool.query('SELECT status,attempt_count,delivered_at IS NOT NULL AS ack FROM public.notification_outbox WHERE id=$1',[intent.outboxId])).rows[0];
  assert.deepEqual(job,{status:'delivered',attempt_count:1,ack:true});
  assert.equal((await worker.runOnce()).status,'idle');
 }
 stage='physical_arm';
 const armedAt=await physicalSource.baseline();
 const bridge=createPhysicalEventBridge({readSource:physicalSource.readSource,db:pool,
  sourceEquipmentId:'4',targetEquipmentId:eq,recipientId,armedAt});
 async function waitFor(action){
  const until=Date.now()+300000;
  while(Date.now()<until){
   const result=await bridge.tick();
   if(result.status===action)return result;
   assert.equal(result.status,'waiting');
   await sleep(3000);
  }
  throw Error('Physical transition not observed');
 }
 console.log('ARMADO: desconecte somente o cabo ether1 do LAB-MIKROTIK. Mantenha VPS e modem ligados.');
 stage='physical_open';
 const opened=await waitFor('opened');
 await confirmDelivery(opened);
 console.log('OK: abertura real, evento de origem #'+opened.sourceEventId+'; alerta entregue.');
 console.log('Mantenha desconectado por mais 30 segundos, até a instrução de reconexão.');
 stage='physical_no_repeat';
 const holdUntil=Date.now()+30000;
 while(Date.now()<holdUntil){
  const row=await physicalSource.readSource({equipmentId:'4',armedAt,sourceEventId:opened.sourceEventId});
  assert.ok(row&&row.status==='offline'&&row.resolved_at===null);
  const age=Date.now()-Date.parse(row.last_check_at);
  assert.ok(Number.isFinite(age)&&age>=0&&age<=60000);
  assert.equal((await bridge.tick()).status,'waiting');
  assert.equal((await worker.runOnce()).status,'idle');
  await sleep(3000);
 }
 assert.equal(Number((await pool.query('SELECT count(*) AS n FROM public.notification_outbox')).rows[0].n),1);
 console.log('OK: 30 segundos sem novas entregas enquanto offline.');
 console.log('RECONECTE agora o cabo ether1 do LAB-MIKROTIK.');
 stage='physical_recovery';
 const recovered=await waitFor('resolved');
 assert.equal(recovered.sourceEventId,opened.sourceEventId);
 assert.equal(recovered.eventId,opened.eventId);
 await confirmDelivery(recovered);
 assert.equal(Number((await pool.query("SELECT count(*) AS n FROM public.notification_outbox WHERE status='delivered'")).rows[0].n),2);
 console.log('OK: recuperação do mesmo evento; duas entregas confirmadas no banco descartável.');
 stage='revoke';
 assert.equal((await tx(c=>changeRecipientState(c,{actorUserId:user,recipientId,operation:'revoke'}))).status,'revoked');
 console.log('OK: destinatário de laboratório revogado.');
 console.log('Confirme no celular os dois alertas TESTE FÍSICO (abertura e recuperação).');
}
main().catch(()=>{console.error('FALHA NA ETAPA: '+stage+' — se desconectou o cabo, reconecte agora.');process.exitCode=1;})
 .finally(async()=>{if(pool)await pool.end();});
