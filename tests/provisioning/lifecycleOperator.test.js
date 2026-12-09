const test=require('node:test');const assert=require('node:assert/strict');
const {id,assertAbsent,releaseAbandoned}=require('../../src/modules/provisioning/lifecycleOperator');
const peer=Buffer.alloc(32,1).toString('base64'),other=Buffer.alloc(32,2).toString('base64');
test('IDs canonical and bounded',()=>{for(const v of ['0','01','1;DROP','9223372036854775808',1])assert.throws(()=>id(v));assert.equal(id('1'),'1');});
test('peer absence checks exact key and overlapping routes',()=>{
 assert.doesNotThrow(()=>assertAbsent(other+'\t10.10.0.6/32, fd00::/64',peer,'10.10.0.5'));
 assert.throws(()=>assertAbsent(peer+'\t(none)',peer,'10.10.0.5'),/PEER_STILL_PRESENT/);
 for(const ip of ['10.10.0.5/32','10.10.0.0/24','0.0.0.0/0'])assert.throws(()=>assertAbsent(other+'\t'+ip,peer,'10.10.0.5'),/ADDRESS_STILL_ROUTED/);
 assert.throws(()=>assertAbsent(other+'\tbad',peer,'10.10.0.5'),/INVALID_ALLOWED_IPS/);
});
test('release requires retired never activated and valid kernel proof',async()=>{
 let called=0;const target={id:'2',state:'retired',activated:false,isolated:true,pool_was_enabled:true,public_key:peer,host:'10.10.0.5'};
 const opts={reservationId:'2',actorId:'1',readTarget:async()=>target,inspect:async()=>other+'\t10.10.0.6/32',release:async(i,a,t)=>{called++;assert.equal(i,'2');assert.equal(a,'1');assert.equal(t,'2026-12-09T12:00:00.000Z');return 'released';},now:()=>Date.parse('2026-12-09T12:00:00Z')};
 assert.equal(await releaseAbandoned(opts),'released');assert.equal(called,1);
 await assert.rejects(releaseAbandoned({...opts,inspect:async()=>peer+'\t(none)'}),/PEER_STILL_PRESENT/);
 await assert.rejects(releaseAbandoned({...opts,readTarget:async()=>({...target,activated:true})}),/RELEASE_NOT_ELIGIBLE/);
 assert.equal(called,1);
});
