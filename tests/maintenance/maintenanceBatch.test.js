const {test}=require('node:test');const assert=require('node:assert/strict');const {runBatch,safeWorkerReport}=require('../../src/modules/maintenance/maintenanceBatch');
test('batch accepts no arbitrary command and advances cursor before work',async()=>{const events=[];const result=await runBatch({readCursor:async()=> '0',next:async c=>{assert.equal(c,'0');return '2';},saveCursor:async id=>events.push('save:'+id),execute:async id=>events.push('run:'+id)});assert.deepEqual(events,['save:2','run:2']);assert.deepEqual(result,{status:'processed',id:'2'});});
test('idle and invalid ID never execute',async()=>{for(const value of [null,'2;bad']){const f={readCursor:async()=> '1',next:async()=>value,saveCursor:async()=>assert.fail(),execute:async()=>assert.fail()};if(value===null)assert.deepEqual(await runBatch(f),{status:'idle'});else await assert.rejects(runBatch(f));}});

test('worker telemetry discards secrets and unknown output',()=>{
 const stdout=[JSON.stringify({status:'confirmed',password:'secret',command:'private SSH command'}),JSON.stringify({status:'unknown secret'}),JSON.stringify({confirmedJournalsRemoved:1}),JSON.stringify({confirmedJournalsRemoved:999}), 'raw private output'].join('\n');
 const stderr=['VERIFIER_DECRYPT','raw secret','VERIFIER_TLS_IDENTITY extra secret'].join('\n');
 assert.deepEqual(safeWorkerReport(stdout,stderr),[{status:'confirmed'},{confirmedJournalsRemoved:1},{diagnostic:'VERIFIER_DECRYPT'}]);
});
