const {validateId}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');
const {canonicalCsr}=require('./certificateSigner');
const {createHash}=require('node:crypto');
const JOBS='SELECT * FROM public.mkm_renewal_sign_jobs()';
const FAILURE='SELECT public.mkm_renewal_failure($1,$2,$3,$4) AS result';
const PERMANENT_CSR=new Set(['INVALID_CSR','INVALID_CSR_SIGNATURE','UNSUPPORTED_CSR_KEY']);
const STORE='SELECT public.mkm_renewal_store($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS result';
async function processRenewalJobs(pool,signer,{enabled=false,profile='lab'}={}){
    const count={issued:0,already_issued:0,ineligible:0,key_or_csr_reused:0,conflict:0,invalid:0,sign_failed:0};
    if(enabled!==true)return {disabled:true,...count};
    const {rows}=await pool.query(JOBS);
    if(!Array.isArray(rows)||rows.length>4)throw Error('INVALID_RENEWAL_JOBS');
    const ids=new Set();
    for(const job of rows){
        validateId(job.renewal_id);validateId(job.reservation_id);address(job.address,profile);
        if(ids.has(job.renewal_id)||!(/^[a-f0-9]{64}$/.test(job.csr_hash)))throw Error('INVALID_RENEWAL_JOBS');
        ids.add(job.renewal_id);
        const csr=canonicalCsr(job.csr);
        if(createHash('sha256').update(csr.der).digest('hex')!==job.csr_hash)throw Error('INVALID_RENEWAL_JOBS');
    }
    async function failed(job,code){
        const result=await pool.query(FAILURE,[job.renewal_id,job.reservation_id,job.csr_hash,code]);
        if(!['retry','rejected','ignored'].includes(result.rows[0]?.result))throw Error('INVALID_RENEWAL_FAILURE_RESULT');
    }
    for(const job of rows){
        let cert;
        try{cert=await signer.sign(job.csr,job.address);}
        catch(error){
            await failed(job,PERMANENT_CSR.has(error?.code)?'CSR_INVALID':'SIGNER_FAILURE');
            count.sign_failed++;continue;
        }
        if(cert.csrHash!==job.csr_hash)throw Error('RENEWAL_SIGNER_MISMATCH');
        const result=await pool.query(STORE,[job.renewal_id,job.reservation_id,job.address,cert.csrHash,
            cert.spkiHash,cert.fingerprint,cert.serial,cert.certificate,cert.notBefore,cert.notAfter]);
        const outcome=result.rows[0]?.result;
        if(!Object.hasOwn(count,outcome)||outcome==='sign_failed')throw Error('INVALID_RENEWAL_RESULT');
        const failureCode={key_or_csr_reused:'KEY_REUSED',conflict:'STORE_CONFLICT',invalid:'STORE_INVALID'}[outcome];
        if(failureCode)await failed(job,failureCode);
        count[outcome]++;
    }
    return count;
}
module.exports={processRenewalJobs};
