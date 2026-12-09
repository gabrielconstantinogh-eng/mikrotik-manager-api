const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {verifyDue,cleanConfirmed}=require('../../src/modules/maintenance/renewalScheduling');
const {journalStore,digest}=require('../../src/modules/maintenance/maintenanceRenewal');
test('verifier disabled or idle never confirms',async()=>{
 const forbidden=()=>{throw Error('unexpected');};
 assert.deepEqual(await verifyDue({query:forbidden},'1'),{status:'disabled'});
 assert.deepEqual(await verifyDue({query:async()=>({rows:[]})},'1',{enabled:true,createConfirmation:forbidden}),{status:'idle'});
});
test('verifier uses only unique DB job and preserves negative result',async()=>{
 const pool={query:async(sql,args)=>{assert.deepEqual(args,['1']);return {rows:[{renewal_id:'7'}]};}};
 const createConfirmation=(c,o)=>({confirm:async(id,job)=>{assert.equal(c,pool);assert.equal(o.enabled,true);assert.equal(id,'1');assert.equal(job,'7');return {status:'verification_failed'};}});
 assert.deepEqual(await verifyDue(pool,'1',{enabled:true,createConfirmation}),{status:'verification_failed',renewalId:'7'});
 await assert.rejects(verifyDue({query:async()=>({rows:[{renewal_id:'7'},{renewal_id:'8'}]})},'1',{enabled:true,createConfirmation}),/AMBIGUOUS/);
});
test('cleanup removes only confirmed matching journal, preserves active and unrelated',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mkm-clean-'));
 try{const csr='-----BEGIN CERTIFICATE REQUEST-----\n'+Buffer.alloc(128,1).toString('base64')+'\n-----END CERTIFICATE REQUEST-----\n';
 const st=journalStore(dir);const common={id:'1',host:'10.10.0.4',old:'a'.repeat(64),csr,hash:digest(csr),phase:'prepared',pass:'f'.repeat(64)};
 for(const job of ['1','2','3'])st.save('1',job,{...common,job},true);
 st.save('2','1',{...common,id:'2',job:'1'},true);
 const meta=job=>({id:'1',job,host:common.host,old:common.old,hash:common.hash});
 const pool={query:async(sql,[id,job])=>{assert.equal(id,'1');return {rows:[{result:job==='1'?meta(job):null}]};}};
 assert.equal(await cleanConfirmed(pool,'1',dir),1);assert.equal(st.read('1','1'),null);assert.ok(st.read('1','2'));assert.ok(st.read('2','1'));
 const bad={query:async(sql,[id,job])=>({rows:[{result:job==='3'?{...meta(job),hash:'b'.repeat(64)}:null}]})};
 await assert.rejects(cleanConfirmed(bad,'1',dir),/MISMATCH/);assert.ok(st.read('1','3'));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
