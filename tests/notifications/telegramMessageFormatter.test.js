'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {formatTelegramNotification:format}=require('../../src/modules/notifications/telegram/telegramMessageFormatter');
const base={eventId:'10',equipmentId:'5',eventType:'equipment_unreachable',
 eventAction:'opened',severity:'critical',occurredAt:'2026-12-22T20:00:00Z'};
test('Management failure does not claim an internet outage',()=>{
 const message=format({...base,message:'password=secret',details:{token:'hidden'}});
 assert.match(message,/não comprova queda de internet/);
 assert.match(message,/Equipamento: #5/);
 assert.doesNotMatch(message,/secret|hidden/);
});
test('Recovery and point transitions have distinct labels',()=>{
 assert.match(format({...base,eventAction:'resolved'}),/Incidente resolvido/);
 assert.match(format({...base,eventAction:'occurred',eventType:'wan_failover'}),/Transição registrada/);
});
test('Unknown types, invalid transitions and invalid dates fail closed',()=>{
 for(const extra of [{eventType:'constructor'},{eventType:'wan_failover'},
  {eventAction:'occurred'},{occurredAt:null},{severity:'unknown'},{equipmentId:'abc'}])
  assert.throws(()=>format({...base,...extra}));
});
test('Link notification includes only safe interface identifier',()=>{
 assert.match(format({...base,eventType:'link_interface_down',interfaceId:'7'}),/Interface: #7/);
});
