'use strict';
// Transient probe: no provider calls, database connections, or socket listener.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {ROLES}=require('../../src/modules/notifications/runtime/runtimePlan');
const {loadRuntimeCredentials}=require('../../src/modules/notifications/runtime/runtimeCredentials');
const expected=Object.freeze({
 publisher:[],maintenance:[],
 telegram:['telegram-bot-id','telegram-token','vault-encryption','vault-lookup'],
 'telegram-poll':['telegram-bot-id','telegram-token','vault-encryption','vault-lookup'],
 email:['brevo-key','brevo-sender','vault-encryption','vault-lookup'],
 digest:['brevo-key','brevo-sender','vault-encryption','vault-lookup'],
 enrollment:['brevo-key','brevo-sender','telegram-bot-id','telegram-token','vault-encryption','vault-lookup']
});
function verify(mode){
 if(!Object.hasOwn(expected,mode)||process.argv.length!==3)throw Error('Mode');
 const user=mode==='enrollment'?'mkm_notify_enroll':ROLES[mode];
 if(process.getuid()===0||os.userInfo().username!==user)throw Error('Identity');
 const status=fs.readFileSync('/proc/self/status','utf8');
 if(!/^NoNewPrivs:\s+1$/m.test(status)||!/^CapEff:\s+0+$/m.test(status))throw Error('Sandbox');
 if(process.env.PGPASSWORD!==undefined||process.env.JWT_SECRET!==undefined)throw Error('Environment');
 const directory=process.env.CREDENTIALS_DIRECTORY;
 const names=directory?fs.readdirSync(directory).sort():[];
 if(JSON.stringify(names)!==JSON.stringify(expected[mode]))throw Error('Credential inventory');
 for(const name of names){
  const meta=fs.lstatSync(path.join(directory,name));
  if(!meta.isFile()||(meta.mode&0o077)!==0)throw Error('Credential mode');
  try{fs.accessSync('/etc/mikrotik-manager/notifications/'+name,fs.constants.R_OK);throw Error('Source readable');}
  catch(e){if(e.code!=='EACCES'&&e.code!=='EPERM')throw e;}
 }
 if(mode==='enrollment'){
  loadRuntimeCredentials({mode:'telegram',directory});
  loadRuntimeCredentials({mode:'email',directory});
 }else loadRuntimeCredentials({mode,directory});
 // Check that the staged runtime dependencies resolve under the real account.
 require('pg');
 require('../../src/modules/notifications/runtime/workerComposition');
 require('../../src/modules/notifications/runtime/enrollmentComposition');
 console.log('MKM_NOTIFICATION_CREDENTIAL_PROBE_OK '+mode);
}
try{verify(process.argv[2]);}catch{console.error('MKM_NOTIFICATION_CREDENTIAL_PROBE_FAILED');process.exitCode=78;}
