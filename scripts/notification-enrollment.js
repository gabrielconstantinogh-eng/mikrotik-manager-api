'use strict';
// Candidate entrypoint; release requires code review, not an env override.
const fs=require('node:fs'),os=require('node:os');
const {Pool}=require('pg');
const {loadRuntimeCredentials}=require('../src/modules/notifications/runtime/runtimeCredentials');
const {createTelegramClient}=require('../src/modules/notifications/telegram/telegramClient');
const {createBrevoClient}=require('../src/modules/notifications/email/brevoClient');
const {createEnrollmentBroker}=require('../src/modules/notifications/runtime/enrollmentBroker');
const {SOCKET,createEnrollmentServer}=require('../src/modules/notifications/runtime/enrollmentTransport');
const REVIEWED=false;
async function main(){
 if(process.env.MKM_NOTIFICATION_ENROLLMENT_ENABLED!=='1')return;
 if(!REVIEWED||process.getuid()===0||os.userInfo().username!=='mkm_notify_enroll'){process.exitCode=78;return;}
 const directory=process.env.CREDENTIALS_DIRECTORY;
 const telegram=loadRuntimeCredentials({mode:'telegram',directory}),email=loadRuntimeCredentials({mode:'email',directory});
 const pool=new Pool({host:'/run/postgresql',port:5432,database:'mikrotik_manager',user:'mkm_notify_enroll',password:'',ssl:false,max:4,connectionTimeoutMillis:5000,statement_timeout:10000,options:'-c search_path=pg_catalog,public -c lock_timeout=5000',application_name:'mkm-notify-enroll'});
 pool.on('error',()=>console.error('MKM_ENROLLMENT_POOL_ERROR'));
 try{
  const identity=(await pool.query('SELECT current_user AS role,current_database() AS db,inet_server_addr() IS NULL AS local')).rows[0];
  if(identity?.role!=='mkm_notify_enroll'||identity.db!=='mikrotik_manager'||!identity.local)throw Error('Identity mismatch');
  const server=createEnrollmentServer({broker:createEnrollmentBroker({pool,vault:telegram.vault,telegram:createTelegramClient({token:telegram.token}),brevo:createBrevoClient(email),botId:telegram.botId})});
  // systemd owns the directory lifecycle. Do not unlink arbitrary paths.
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(SOCKET,()=>{try{fs.chmodSync(SOCKET,0o660);resolve();}catch(e){server.close();reject(e);}});});
  await new Promise(resolve=>{const stop=()=>server.close(resolve);process.once('SIGTERM',stop);process.once('SIGINT',stop);});
 }finally{await pool.end();}
}
main().catch(()=>{console.error('MKM_ENROLLMENT_START_FAILED');process.exitCode=78;});
