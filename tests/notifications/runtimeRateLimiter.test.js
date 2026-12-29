'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createDeliveryRateLimiter}=require('../../src/modules/notifications/runtime/rateLimiter');
const {createNotificationWorker}=require('../../src/modules/notifications/notificationDeliveryWorker');
test('digest uses dedicated reservation and shared email pause',async()=>{
 const calls=[];const l=createDeliveryRateLimiter({mode:'digest',db:{async query(sql,args){calls.push({sql,args});return {rows:[{allowed:false,retry_after_seconds:12}]};}}});
 assert.deepEqual(await l.reserve({recipientRef:'4'}),{allowed:false,retryAfterSeconds:12});
 await l.pause(120);assert.match(calls[0].sql,/rate_digest/);assert.match(calls[1].sql,/pause_email/);
});
test('local denial defers lease without transport or provider rejection',async()=>{
 const claim={id:'9',channel:'email',recipientRef:'4',leaseToken:'token',eventId:'3',eventAction:'opened'};
 let deferred;
 const w=createNotificationWorker({enabled:true,channel:'email',
 repository:{claimNext:async()=>claim,acknowledge:async()=>assert.fail(),reject:async()=>assert.fail(),deferLocal:async a=>{deferred=a;return {status:'queued'};}},
 deliver:async()=>assert.fail(),rateLimiter:{reserve:async()=>({allowed:false,retryAfterSeconds:60}),pause:async()=>assert.fail()}});
 assert.equal((await w.runOnce()).status,'queued');assert.deepEqual(deferred,{id:'9',token:'token',retryAfterSeconds:60});
});
test('provider 429 pauses channel before rejecting actual attempt',async()=>{
 const order=[];const w=createNotificationWorker({enabled:true,channel:'email',
 repository:{claimNext:async()=>({id:'9',channel:'email',recipientRef:'4',leaseToken:'token'}),acknowledge:async()=>assert.fail(),deferLocal:async()=>assert.fail(),reject:async()=>{order.push('reject');return {status:'queued'};}},
 rateLimiter:{reserve:async()=>({allowed:true,retryAfterSeconds:0}),pause:async n=>order.push(n)},
 deliver:async()=>({outcome:'rate_limited',retryAfterSeconds:90})});
 await w.runOnce();assert.deepEqual(order,[90,'reject']);
});
