'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {ROLES}=require('../../src/modules/notifications/runtime/runtimePlan');
const dir=path.resolve(__dirname,'../../deploy/notifications');
test('six units default off, use fixed identities, gate and restricted credentials',()=>{
 for(const [mode,role] of Object.entries(ROLES)){
  const unit=fs.readFileSync(path.join(dir,'mikrotik-notification-'+mode+'.service'),'utf8');
  assert.ok(unit.includes('User='+role+'\n'));assert.ok(unit.includes('Group='+role+'\n'));
  assert.match(unit,/Environment=MKM_NOTIFICATION_ENABLED=0/);
  assert.match(unit,/ConditionPathExists=.*runtime-reviewed/);
  assert.match(unit,/RestartPreventExitStatus=78/);assert.match(unit,/ProtectSystem=strict/);
  if(['publisher','maintenance'].includes(mode)){assert.doesNotMatch(unit,/LoadCredential=/);assert.match(unit,/PrivateNetwork=yes/);}
  else if(mode.startsWith('telegram')){assert.match(unit,/LoadCredential=telegram-token:/);assert.doesNotMatch(unit,/LoadCredential=brevo-key:/);}
  else{assert.match(unit,/LoadCredential=brevo-key:/);assert.doesNotMatch(unit,/LoadCredential=telegram-token:/);}
 }
});
