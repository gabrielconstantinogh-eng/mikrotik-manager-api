'use strict';
// Physical QA: read-only source, disposable destination, no router writes.
const {Pool}=require('pg');
const {randomBytes}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {setTimeout:sleep}=require('node:timers/promises');
const physicalSource=require('./telegram-physical-source');
const {createPhysicalEventBridge}=require('./telegram-physical-event-bridge');
const assert=require('node:assert/strict');
const root='../../src/modules/notifications/';
const {createBrevoClient}=require(root+'email/brevoClient');
const {createRecipientVault,normalizeDestination}=require(root+'recipientVault');
const {createEmailEnrollmentService}=require(root+'email/emailEnrollmentService');
const {changeRecipientState}=require(root+'recipientStateService');
const {createDigestScheduleRepository}=require(root+'digest/digestScheduleRepository');
const {createEmailEventPublisher}=require(root+'email/emailEventPublisher');
const {createEmailDeliveryAdapter}=require(root+'email/emailDeliveryAdapter');
const {createDigestScheduler}=require(root+'digest/digestScheduler');
const {createDigestDeliveryAdapter}=require(root+'digest/digestDeliveryAdapter');
const {createNotificationWorker}=require(root+'notificationDeliveryWorker');
const urgentRepo=require(root+'notificationOutboxRepository');
const digestRepo=require(root+'digest/digestOutboxRepository');
const maxReal=4;
let pool,stage='guard',sent=0;
async function tx(work){
 const c=await pool.connect();
 try{await c.query('BEGIN');const result=await work(c);await c.query('COMMIT');return result;}
 catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
function readChallenge(){
 console.log('Abra o email de confirmação e cole somente o código de 43 caracteres (entrada oculta).');
 const p=spawnSync('bash',['-c','set +x; IFS= read -rs -t 480 code </dev/tty || exit 1; printf "%s" "$code"'],
  {encoding:'utf8',timeout:485000,stdio:['ignore','pipe','ignore']});
 assert.equal(p.status,0);
 const code=p.stdout.trim();assert.match(code,/^[A-Za-z0-9_-]{43}$/);
 return code;
}
function worker(repo,deliver){
 return createNotificationWorker({channel:'email',enabled:true,deliver,repository:{
  claimNext:a=>repo.claimNext(pool,a),acknowledge:a=>repo.acknowledge(pool,a),reject:a=>repo.reject(pool,a)}});
}
async function main(){
 const socket=process.env.MKM_EMAIL_LAB_SOCKET;
 assert.match(socket??'',/^\/tmp\/mkm-email-socket\.[A-Za-z0-9]+\/pg$/);
 assert.ok(process.env.MKM_EMAIL_LAB_PASSWORD);
 pool=new Pool({host:socket,port:5432,user:'postgres',database:'mikrotik_manager',
  password:process.env.MKM_EMAIL_LAB_PASSWORD,connectionTimeoutMillis:5000,statement_timeout:10000,max:3});
 const guard=await pool.query(`
 SELECT current_database() AS db,
 (SELECT count(*)::int FROM public.schema_migrations WHERE version='045_email_delivery_outbox.sql') AS migration,
 (SELECT count(*)::int FROM public.users) AS users,
 (SELECT count(*)::int FROM public.equipments) AS equipments,
 (SELECT count(*)::int FROM public.notification_outbox) AS jobs,
 (SELECT count(*)::int FROM public.notification_digest_runs) AS digests
 `);
 assert.deepEqual(guard.rows[0],{db:'mikrotik_manager',migration:1,users:0,equipments:0,jobs:0,digests:0});
 stage='physical_preflight';
 await physicalSource.baseline();
 console.log('OK: LAB-MIKROTIK #4 online, sem incidentes, origem somente leitura.');
 stage='brevo_config';
 const client=createBrevoClient({apiKey:process.env.BREVO_API_KEY,senderEmail:process.env.BREVO_SENDER});
 const destination=normalizeDestination('email',process.env.BREVO_RECIPIENT);
 delete process.env.BREVO_API_KEY;delete process.env.BREVO_SENDER;delete process.env.BREVO_RECIPIENT;
 delete process.env.MKM_EMAIL_LAB_PASSWORD;
 let attempts=0;
 const brevo={async sendMessage(args){
  assert.equal(args.to,destination);assert.ok(++attempts<=maxReal);
  try{
   const result=await client.sendMessage({...args,subject:'[LAB FISICO] '+args.subject,
    text:'TESTE FÍSICO — LAB-MIKROTIK (origem #4, espelho descartável)\n\n'+args.text,
    html:args.html.replace(/(<body[^>]*>)/i,'$1<p>TESTE FÍSICO — LAB-MIKROTIK (origem #4, espelho descartável)</p>')});
   assert.equal(result.status,'accepted');sent++;return result;
  }catch(e){
   const safe=['RATE_LIMITED','INVALID_CREDENTIALS_OR_PERMISSION','REQUEST_REJECTED','UNKNOWN_OUTCOME'];
   console.error('Brevo: '+(safe.includes(e?.code)?e.code:'UNCONFIRMED'));
   throw e;
  }
 }};
 const vault=createRecipientVault({encryptionKey:randomBytes(32),lookupKey:randomBytes(32)});
 stage='enrollment';
 const user=(await pool.query("INSERT INTO public.users(username,password_hash) VALUES('email-lab','fixture-not-real') RETURNING id::text")).rows[0].id;
 const enrollment=createEmailEnrollmentService({pool,vault,brevo});
 const enrolled=await enrollment.enroll({actorUserId:user,email:destination});
 assert.equal(enrolled.status,'challenge_sent');
 const recipientId=enrolled.recipientId;
 stage='confirmation';
 const proof=await enrollment.confirm({actorUserId:user,recipientId,challenge:readChallenge()});
 assert.equal(proof.status,'verified');
 assert.deepEqual((await pool.query('SELECT status,enabled FROM public.notification_recipients WHERE id=$1',[recipientId])).rows[0],
  {status:'verified',enabled:false});
 console.log('OK: confirmação real pelo código recebido; opt-in ainda desligado.');
 stage='preferences';
 assert.equal((await tx(c=>changeRecipientState(c,{actorUserId:user,recipientId,operation:'enable'}))).status,'updated');
 const preferences=createDigestScheduleRepository({pool});
 assert.equal((await preferences.setPreferences({actorUserId:user,recipientId,urgentEnabled:true,digestEnabled:true,
  sendEmpty:false,localTime:'18:00',timezone:'America/Sao_Paulo'})).status,'updated');
 const eq=(await pool.query("INSERT INTO public.equipments(name,host,username) VALUES('LAB-MIKROTIK espelho email','192.0.2.43','fixture') RETURNING id::text")).rows[0].id;
 await pool.query(`INSERT INTO public.monitoring_settings(equipment_id,enabled,password_ciphertext,password_nonce,password_auth_tag,status,last_check_at)
 VALUES($1,true,$2,$3,$4,'online',statement_timestamp())`,[eq,Buffer.from([1]),Buffer.alloc(12),Buffer.alloc(16)]);
 const authorizeEquipment=async(_db,s)=>s.recipientId===recipientId&&s.equipmentId===eq;
 // This attests ONLY the mirrored physical incident, not all primary events
 // or continuous network coverage. Report is labeled a physical test.
 const resolveScope=async(_db,s)=>({historyComplete:s.recipientId===recipientId,equipmentIds:s.recipientId===recipientId?[eq]:[]});
 const publish=createEmailEventPublisher({authorizeEquipment,readEvidence:async()=>({})});
 const urgent=worker(urgentRepo,createEmailDeliveryAdapter({db:pool,vault,brevo,authorizeEquipment}));
 const digest=worker(digestRepo,createDigestDeliveryAdapter({db:pool,vault,brevo,resolveScope}));
 async function confirmDelivery(event){
  assert.equal((await urgent.runOnce()).status,'delivered');
  const job=(await pool.query('SELECT status,attempt_count,delivered_at IS NOT NULL AS ack FROM public.notification_outbox WHERE id=$1',[event.outboxId])).rows[0];
  assert.deepEqual(job,{status:'delivered',attempt_count:1,ack:true});
  assert.equal((await urgent.runOnce()).status,'idle');
 }
 stage='physical_arm';
 const armedAt=await physicalSource.baseline();
 const bridge=createPhysicalEventBridge({readSource:physicalSource.readSource,db:pool,
  sourceEquipmentId:'4',targetEquipmentId:eq,recipientId,armedAt,publish});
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
 console.log('ARMADO: desconecte somente ether1 do LAB-MIKROTIK. Mantenha VPS, modem e seu acesso SSH ligados.');
 stage='physical_open';
 const opened=await waitFor('opened');
 await confirmDelivery(opened);
 console.log('OK: abertura real, evento de origem #'+opened.sourceEventId+'; Brevo aceitou alerta.');
 console.log('Mantenha desconectado por mais 30 segundos, até a instrução de reconexão.');
 stage='physical_no_repeat';
 const holdUntil=Date.now()+30000;
 while(Date.now()<holdUntil){
  const row=await physicalSource.readSource({equipmentId:'4',armedAt,sourceEventId:opened.sourceEventId});
  assert.ok(row&&row.status==='offline'&&row.resolved_at===null);
  const age=Date.now()-Date.parse(row.last_check_at);
  assert.ok(Number.isFinite(age)&&age>=0&&age<=60000);
  assert.equal((await bridge.tick()).status,'waiting');
  assert.equal((await urgent.runOnce()).status,'idle');
  await sleep(3000);
 }
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.notification_outbox')).rows[0].n,1);
 console.log('OK: 30 segundos sem novas entregas enquanto offline.');
 console.log('RECONECTE agora o cabo ether1 do LAB-MIKROTIK.');
 stage='physical_recovery';
 const recovered=await waitFor('resolved');
 assert.equal(recovered.sourceEventId,opened.sourceEventId);
 assert.equal(recovered.eventId,opened.eventId);
 await confirmDelivery(recovered);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM public.notification_outbox WHERE status='delivered'")).rows[0].n,2);
 console.log('OK: recuperação do mesmo evento físico; duas entregas confirmadas.');
 stage='digest_schedule';
 // Accelerate only the isolated lab cursor. Real scheduler computes next
 // boundary; no clock changes, no waiting until the configured wall hour.
 await pool.query(`UPDATE public.notification_email_preferences SET
 window_start_at=$2::timestamptz,
 next_due_at=date_trunc('milliseconds',statement_timestamp()),
 next_local_date=(statement_timestamp() AT TIME ZONE timezone)::date
 WHERE recipient_id=$1`,[recipientId,armedAt]);
 const scheduler=createDigestScheduler({pool,enabled:true});
 const scheduled=await scheduler.runOnce();
 assert.equal(scheduled.pending,1);
 const repeated=await scheduler.runOnce();
 assert.equal(repeated.pending,0);
 assert.equal(repeated.duplicate,0);
 console.log('OK: cursor avançado e identidade diária única.');
 stage='digest_materialize';
 const materializer=digestRepo.createDigestMaterializer({pool,resolveScope,enabled:true});
 const materialized=await materializer.runOnce();assert.equal(materialized.status,'queued');
 const snapshot=(await pool.query('SELECT snapshot FROM public.notification_digest_runs WHERE id=$1',[materialized.runId])).rows[0].snapshot;
 assert.equal(snapshot.groups.length,1);
 assert.equal(snapshot.opened,1);assert.equal(snapshot.resolved,1);assert.equal(snapshot.ongoing,0);
 const group=snapshot.groups[0];
 assert.equal(group.eventType,'equipment_unreachable');
 assert.equal(group.equipmentId,eq);assert.ok(group.incidentMs>0);
 console.log('OK: resumo contém exclusivamente o incidente físico resolvido.');
 assert.equal((await materializer.runOnce()).status,'idle');
 stage='digest_delivery';
 assert.equal((await digest.runOnce()).status,'delivered');
 assert.equal((await digest.runOnce()).status,'idle');
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM public.notification_digest_runs WHERE status='delivered' AND attempt_count=1")).rows[0].n,1);
 console.log('OK: resumo único materializado e aceito; nova execução não duplicou.');
 stage='revoke';
 assert.equal((await tx(c=>changeRecipientState(c,{actorUserId:user,recipientId,operation:'revoke'}))).status,'revoked');
 assert.equal((await tx(c=>publish(c,{eventId:opened.eventId,eventAction:'resolved',recipientId}))).status,'suppressed');
 assert.equal((await urgent.runOnce()).status,'idle');assert.equal((await digest.runOnce()).status,'idle');
 assert.equal(sent,maxReal);assert.equal(attempts,maxReal);
 console.log('OK: revogação bloqueou novas entregas.');
 console.log('Brevo aceitou '+maxReal+' mensagens. Confirme o recebimento na caixa de entrada.');
}
main().catch(error=>{
 // Only allowlisted diagnostics; never dump assertion values, SQL or secrets.
 const code=typeof error?.code==='string'&&/^(ERR_ASSERTION|[0-9A-Z]{5})$/.test(error.code)?error.code:'UNCLASSIFIED';
 console.error('FALHA NA ETAPA: '+stage+' | aceitas: '+sent+' | codigo: '+code+' — se desconectou o cabo, reconecte agora.');
 process.exitCode=1;
})
 .finally(async()=>{if(pool)await pool.end();});
