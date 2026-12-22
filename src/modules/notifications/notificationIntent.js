'use strict';
const {createHash}=require('node:crypto');

const ACTIONS=new Set(['opened','resolved','occurred']);
const CHANNELS=new Set(['telegram','email']);
function canonicalId(value,name){
 if(typeof value!=='string'||!/^[1-9][0-9]{0,18}$/.test(value)||
    BigInt(value)>9223372036854775807n)
  throw Error('Invalid '+name);
 return value;
}

// Internal row identity only: no destinations, passwords, tokens or content.
// The key is deterministic across retries and process restarts; it is not a
// bearer token. Persisted uniqueness is also enforced by PostgreSQL.
function makeNotificationDeliveryKey({
 eventId,eventAction,channel,recipientRef
}={}){
 const e=canonicalId(eventId,'eventId');
 const r=canonicalId(recipientRef,'recipientRef');
 if(!ACTIONS.has(eventAction))throw Error('Invalid eventAction');
 if(!CHANNELS.has(channel))throw Error('Invalid channel');
 return createHash('sha256').update(JSON.stringify([
  'mkm-notification-outbox-v1',e,eventAction,channel,r
 ])).digest('hex');
}

function buildNotificationIntent({
 eventId,eventAction,channel,recipientRef
}={}){
 const idempotencyKey=makeNotificationDeliveryKey({
  eventId,eventAction,channel,recipientRef
 });
 return Object.freeze({
  eventId,eventAction,channel,recipientRef,idempotencyKey
 });
}

module.exports={makeNotificationDeliveryKey,buildNotificationIntent};
