'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const outbox=require('../../src/modules/notifications/notificationOutboxRepository');
const digest=require('../../src/modules/notifications/digest/digestOutboxRepository');
const token='10000000-0000-4000-8000-000000000001';
test('email expired lease is not reclaimable while Telegram remains reclaimable',async()=>{
 await outbox.claimNext({query:async(sql)=>{assert.match(sql,/o.channel='telegram' AND o.status='leased'/);return {rows:[]};}},{channel:'email'});
 await digest.claimNext({query:async(sql)=>{assert.doesNotMatch(sql,/OR \(d.status='leased'/);return {rows:[]};}},{channel:'email'});
});
test('ambiguous email rejection uses terminal branch',async()=>{
 await outbox.reject({query:async(sql,args)=>{assert.match(sql,/channel='email' AND \$4 IN \('UNKNOWN_OUTCOME','TRANSPORT_TIMEOUT'\)/);assert.equal(args[3],'UNKNOWN_OUTCOME');return {rows:[{status:'dead'}]};}},{id:'1',token,errorCode:'UNKNOWN_OUTCOME'});
 await digest.reject({query:async(sql)=>{assert.match(sql,/WHEN \$3 IN \('PROVIDER_REJECTED','UNKNOWN_OUTCOME','TRANSPORT_TIMEOUT'\)/);return {rows:[{status:'dead'}]};}},{id:'1',token,errorCode:'UNKNOWN_OUTCOME'});
});
test('maintenance reconciles abandoned email leases with unknown outcome',async()=>{
 await outbox.sweep({query:async(sql)=>{assert.match(sql,/channel='email' OR attempt_count>=12/);assert.match(sql,/THEN 'UNKNOWN_OUTCOME'/);return {rowCount:1};}});
 await digest.sweep({query:async(sql)=>{assert.match(sql,/THEN 'UNKNOWN_OUTCOME'/);return {rowCount:1};}});
});
