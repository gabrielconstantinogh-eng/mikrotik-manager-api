'use strict';
// Synthetic process only, no imports from API, no database/provider access.
const fs=require('node:fs'),os=require('node:os');
const mode=process.argv[2],scenario=process.argv[3];
if(!['publisher','telegram','telegram-poll','email','digest','maintenance','enrollment'].includes(mode))process.exit(78);
if(process.getuid()===0||process.env.MKM_NOTIFICATION_ENABLED!=='0')process.exit(78);
const status=fs.readFileSync('/proc/self/status','utf8');
if(!/^NoNewPrivs:\s+1$/m.test(status)||!/^CapEff:\s+0+$/m.test(status))process.exit(78);
if(process.env.PGPASSWORD!==undefined||process.env.JWT_SECRET!==undefined)process.exit(78);
if(mode==='enrollment'&&(!process.env.CREDENTIALS_DIRECTORY||fs.readdirSync(process.env.CREDENTIALS_DIRECTORY).length!==6))process.exit(78);
if(process.env.CREDENTIALS_DIRECTORY){
 for(const name of fs.readdirSync(process.env.CREDENTIALS_DIRECTORY)){
  if(fs.readFileSync(process.env.CREDENTIALS_DIRECTORY+'/'+name,'utf8')!=='synthetic-systemd-probe\n')process.exit(78);
 }
}
if(scenario==='configuration-error')process.exit(78);
if(scenario!=='normal')process.exit(78);
console.log(JSON.stringify({event:'probe_ready',mode,uid:process.getuid(),user:os.userInfo().username}));
const timer=setInterval(()=>{},1000);
process.on('SIGTERM',()=>{clearInterval(timer);console.log(JSON.stringify({event:'probe_stopped',mode}));});
