const {createHash}=require('node:crypto');
const {validateId,hashToken,ProvisioningError,issueToken}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');
const {canonicalCsr}=require('../certificates/certificateSigner');

function newMonitorCredential(encrypt){
    const password=issueToken().token;
    return {password,encrypted:encrypt(password)};
}
async function storeMonitorCredential(client,id,encrypted){
    validateId(id);
    await client.query("INSERT INTO provisioning_bootstrap_credentials(reservation_id,username,password_ciphertext,password_nonce,password_auth_tag) VALUES($1,'mkm-monitor',$2,$3,$4)",
        [id,encrypted.ciphertext,encrypted.nonce,encrypted.authTag]);
}
function createDeliveryService(pool,{profile=process.env.MKM_DEPLOYMENT_PROFILE ?? 'lab'}={}){
    async function request({id,proofToken,csr,fingerprint},source,report=false){
        validateId(id);
        const hash=hashToken(proofToken);
        try{address(source,profile);}catch{throw new ProvisioningError(403,'BOOTSTRAP_DENIED','Ativação não autorizada.');}
        let normalized=null,digest=null;
        if(report){
            if(typeof fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(fingerprint))throw new ProvisioningError(400,'INVALID_FINGERPRINT','Fingerprint inválido.');
        }else{
            try{
                const parsed=canonicalCsr(csr);
                normalized=parsed.pem;
                digest=createHash('sha256').update(parsed.der).digest('hex');
            }catch{throw new ProvisioningError(400,'INVALID_CSR','CSR inválida.');}
        }
        const result=await pool.query('SELECT public.mkm_bootstrap_csr($1::bigint,$2::inet,$3::bytea,$4::text,$5::text,$6::text) AS result',
            [id,source,hash,normalized,digest,report?fingerprint:null]);
        const data=result.rows[0]?.result;
        if(!data)throw new ProvisioningError(403,'BOOTSTRAP_DENIED','Ativação não autorizada.');
        if(data.status==='csr_conflict')throw new ProvisioningError(409,'CSR_CONFLICT','CSR já vinculada.');
        if(data.status==='rejected')throw new ProvisioningError(422,'CSR_REJECTED','CSR rejeitada.');
        return data;
    }
    return {submit:(body,source)=>request(body,source),report:(body,source)=>request(body,source,true)};
}
async function processCertificateJobs(pool,certificates){
    const {rows}=await pool.query('SELECT * FROM public.mkm_bootstrap_sign_jobs()');
    const count={issued:0,rejected:0,retry:0,discarded:0};
    for(const job of rows){
        let cert;
        try{cert=await certificates.issue({reservationId:job.reservation_id,actorId:job.actor_id,csr:job.csr});}
        catch(e){
            const permanent=['INVALID_CSR','INVALID_CSR_SIGNATURE','UNSUPPORTED_CSR_KEY','CERTIFICATE_CSR_REUSED','CERTIFICATE_KEY_REUSED','CERTIFICATE_RENEWAL_TOO_EARLY','CERTIFICATE_ROTATION_PENDING'].includes(e.code);
            const result=await pool.query('SELECT public.mkm_bootstrap_sign_result($1,NULL,$2) AS recorded',[job.reservation_id,permanent]);
            count[result.rows[0]?.recorded?(permanent?'rejected':'retry'):'discarded']++;
            continue;
        }
        const result=await pool.query('SELECT public.mkm_bootstrap_sign_result($1,$2,FALSE) AS recorded',[job.reservation_id,cert.id]);
        count[result.rows[0]?.recorded?'issued':'discarded']++;
    }
    return count;
}
module.exports={newMonitorCredential,storeMonitorCredential,createDeliveryService,processCertificateJobs};
