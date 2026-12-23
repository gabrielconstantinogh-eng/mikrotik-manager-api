'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {formatEmailConfirmation,formatEmailNotification}=require('../../src/modules/notifications/email/emailMessageFormatter');
const event={eventId:'25',equipmentId:'4',eventType:'equipment_unreachable',eventAction:'opened',severity:'critical',occurredAt:'2026-12-23T01:00:00Z'};
test('Confirmation has out-of-band challenge and no activation',()=>{
 const challenge=randomBytes(32).toString('base64url');
 const m=formatEmailConfirmation({challenge});
 assert.ok(m.text.includes(challenge)&&m.html.includes(challenge));
 assert.match(m.text,/não habilita/);assert.ok(!m.subject.includes(challenge));
 assert.throws(()=>formatEmailConfirmation({challenge:'<script>'}));
});
test('Email event uses safe projection and management disclaimer',()=>{
 const m=formatEmailNotification({...event,message:'SECRET',details:{secret:'SECRET'},equipmentName:'<script>'});
 assert.match(m.text,/Equipamento: #4/);assert.match(m.html,/não comprova queda/);
 assert.ok(!m.html.includes('SECRET')&&!m.html.includes('<script>'));
});
test('Recovery duration and transition validation',()=>{
 const m=formatEmailNotification({...event,eventAction:'resolved',startedAt:'2026-12-23T00:00:00Z'});
 assert.match(m.text,/1h 0min 0s/);
 assert.throws(()=>formatEmailNotification({...event,eventAction:'occurred'}));
 assert.throws(()=>formatEmailNotification({...event,eventAction:'resolved',startedAt:'2026-12-24T00:00:00Z'}));
});
