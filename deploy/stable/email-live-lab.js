'use strict';
// Manual opt-in QA only. Synthetic confirmed events; no router connection.
const {Pool}=require('pg');
const {randomBytes}=require('node:crypto');
const {spawnSync}=require('node:child_process');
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
const digestOnly=process.argv[2]==='--digest-only';
const maxReal=digestOnly?2:5;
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
 stage='brevo_config';
 const client=createBrevoClient({apiKey:process.env.BREVO_API_KEY,senderEmail:process.env.BREVO_SENDER});
 const destination=normalizeDestination('email',process.env.BREVO_RECIPIENT);
 delete process.env.BREVO_API_KEY;delete process.env.BREVO_SENDER;delete process.env.BREVO_RECIPIENT;
 delete process.env.MKM_EMAIL_LAB_PASSWORD;
 let attempts=0;
 const brevo={async sendMessage(args){
  assert.equal(args.to,destination);assert.ok(++attempts<=maxReal);
  try{
   const result=await client.sendMessage({...args,subject:'[LAB SIMULADO] '+args.subject,
    text:'TESTE DE LABORATÓRIO — EVENTOS SIMULADOS\n\n'+args.text,
    html:args.html.replace(/(<body[^>]*>)/i,'$1<p>TESTE DE LABORATÓRIO — EVENTOS SIMULADOS</p>')});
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
 const eq=(await pool.query("INSERT INTO public.equipments(name,host,username) VALUES('LAB Email - simulado','192.0.2.43','fixture') RETURNING id::text")).rows[0].id;
 await pool.query(`INSERT INTO public.monitoring_settings(equipment_id,enabled,password_ciphertext,password_nonce,password_auth_tag,status,last_check_at)
 VALUES($1,true,$2,$3,$4,'offline',statement_timestamp())`,[eq,Buffer.from([1]),Buffer.alloc(12),Buffer.alloc(16)]);
 const iface=(await pool.query(`INSERT INTO public.monitoring_interfaces(equipment_id,routeros_id,name,type,classification,alerts_enabled)
 VALUES($1,'*1','wan-lab','ether','wan_secondary',true) RETURNING id::text`,[eq])).rows[0].id;
 const authorizeEquipment=async(_db,s)=>s.recipientId===recipientId&&s.equipmentId===eq;
 const resolveScope=async(_db,s)=>({historyComplete:s.recipientId===recipientId,equipmentIds:s.recipientId===recipientId?[eq]:[]});
 const publish=createEmailEventPublisher({authorizeEquipment,readEvidence:async(_db,s)=>({
  pathVerified:s.equipmentId===eq,routeScopeVerified:s.equipmentId===eq,redundancyVerified:s.equipmentId===eq,historyComplete:s.equipmentId===eq})});
 // In digest-only replay, earlier urgent scenarios use an explicitly simulated
 // provider acceptance; no external alert is repeated.
 const urgentTransport=digestOnly?{async sendMessage(args){
  assert.equal(args.to,destination);return {status:'accepted'};
 }}:brevo;
 const urgent=worker(urgentRepo,createEmailDeliveryAdapter({db:pool,vault,brevo:urgentTransport,authorizeEquipment}));
 const digest=worker(digestRepo,createDigestDeliveryAdapter({db:pool,vault,brevo,resolveScope}));
 async function open(type,severity,link=false){
  return tx(async c=>{
   await c.query('UPDATE public.monitoring_settings SET last_check_at=statement_timestamp() WHERE equipment_id=$1',[eq]);
   const eventId=(await c.query(`INSERT INTO public.monitoring_events(equipment_id,interface_id,event_type,severity,message,details,started_at)
    VALUES($1,$2,$3,$4,'LAB synthetic confirmed event','{"pathVerified":true}'::jsonb,statement_timestamp()) RETURNING id::text`,
    [eq,link?iface:null,type,severity])).rows[0].id;
   return {eventId,result:await publish(c,{eventId,eventAction:'opened',recipientId})};
  });
 }
 async function resolve(eventId){
  return tx(async c=>{
   await c.query('UPDATE public.monitoring_settings SET status=\'online\',last_check_at=statement_timestamp() WHERE equipment_id=$1',[eq]);
   await c.query('UPDATE public.monitoring_events SET resolved_at=statement_timestamp() WHERE id=$1',[eventId]);
   return publish(c,{eventId,eventAction:'resolved',recipientId});
  });
 }
 stage='urgent_open';
 const outage=await open('equipment_unreachable','critical');
 assert.equal(outage.result.status,'enqueued');
 assert.equal((await urgent.runOnce()).status,'delivered');
 assert.equal((await urgent.runOnce()).status,'idle');
 stage='urgent_recovery';
 assert.equal((await resolve(outage.eventId)).status,'enqueued');
 assert.equal((await urgent.runOnce()).status,'delivered');
 console.log(digestOnly?'OK: abertura e recuperação reproduzidas com transporte simulado.':'OK: abertura e recuperação aceitas pelo Brevo, sem duplicidade na fila.');
 stage='minor_events';
 for(const type of ['link_high_latency','link_packet_loss']){
  const e=await open(type,'warning',true);
  assert.equal(e.result.status,'digest_recorded');
  assert.equal((await resolve(e.eventId)).status,'digest_recorded');
 }
 assert.equal((await urgent.runOnce()).status,'idle');
 console.log('OK: latência e perda de pacotes não geraram envio urgente.');
 stage='recurrence';
 // Two distinct closed historical outages, solely as synthetic fixtures.
 // Third current opening goes through actual publisher and correlation SQL.
 await pool.query(`INSERT INTO public.monitoring_events(equipment_id,interface_id,event_type,severity,message,started_at,resolved_at)
 SELECT $1,$2,'link_interface_down','critical','LAB historical fixture',statement_timestamp()-n*interval '1 minute',
 statement_timestamp()-(n-1)*interval '1 minute' FROM unnest(ARRAY[20,10]) n`,[eq,iface]);
 const recurring=await open('link_interface_down','critical',true);
 assert.equal(recurring.result.status,'enqueued');assert.equal(recurring.result.reason,'recurring_link');
 assert.equal((await urgent.runOnce()).status,'delivered');
 assert.equal((await urgent.runOnce()).status,'idle');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.notification_email_recurrence_markers')).rows[0].n,1);
 console.log('OK: três quedas distintas dispararam alerta de recorrência e marcador persistente.');
 stage='digest_schedule';
 // Accelerate only the isolated lab cursor. Real scheduler computes next
 // boundary; no clock changes, no waiting until the configured wall hour.
 await pool.query(`UPDATE public.notification_email_preferences SET
 window_start_at=date_trunc('milliseconds',statement_timestamp())-interval '1 hour',
 next_due_at=date_trunc('milliseconds',statement_timestamp()),
 next_local_date=(statement_timestamp() AT TIME ZONE timezone)::date
 WHERE recipient_id=$1`,[recipientId]);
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
 assert.ok(snapshot.groups.some(g=>g.eventType==='link_high_latency'));
 assert.ok(snapshot.groups.some(g=>g.eventType==='link_packet_loss'));
 assert.ok(snapshot.groups.some(g=>g.eventType==='equipment_unreachable'));
 assert.equal((await materializer.runOnce()).status,'idle');
 stage='digest_delivery';
 assert.equal((await digest.runOnce()).status,'delivered');
 assert.equal((await digest.runOnce()).status,'idle');
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM public.notification_digest_runs WHERE status='delivered' AND attempt_count=1")).rows[0].n,1);
 console.log('OK: resumo único materializado e aceito; nova execução não duplicou.');
 stage='revoke';
 assert.equal((await tx(c=>changeRecipientState(c,{actorUserId:user,recipientId,operation:'revoke'}))).status,'revoked');
 assert.equal((await tx(c=>publish(c,{eventId:recurring.eventId,eventAction:'opened',recipientId}))).status,'suppressed');
 assert.equal((await urgent.runOnce()).status,'idle');assert.equal((await digest.runOnce()).status,'idle');
 assert.equal(sent,maxReal);assert.equal(attempts,maxReal);
 console.log('OK: revogação bloqueou novas entregas.');
 console.log('Brevo aceitou '+maxReal+' mensagens. Confirme o recebimento na caixa de entrada.');
}
main().catch(error=>{
 // Only allowlisted diagnostics; never dump assertion values, SQL or secrets.
 const code=typeof error?.code==='string'&&/^(ERR_ASSERTION|[0-9A-Z]{5})$/.test(error.code)?error.code:'UNCLASSIFIED';
 console.error('FALHA NA ETAPA: '+stage+' | aceitas: '+sent+' | codigo: '+code);
 process.exitCode=1;
})
 .finally(async()=>{if(pool)await pool.end();});
