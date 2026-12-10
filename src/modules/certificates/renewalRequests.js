const {randomBytes,createHash}=require('node:crypto');
const {validateId,hashToken,ProvisioningError}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');
const {canonicalCsr}=require('./certificateSigner');

function renewalHash(token){
    // Validate canonical 256-bit base64url token; distinct hash domain from bootstrap.
    hashToken(token);
    return createHash('sha256').update('mkm-renewal-v1\0','ascii').update(token,'ascii').digest();
}
function issueRenewalCredential(){
    const token=randomBytes(32).toString('base64url');
    return {token,hash:renewalHash(token)};
}
function denied(){return new ProvisioningError(403,'RENEWAL_DENIED','Renovação não autorizada.');}
function createRenewalRequests(pool,{enabled=false,profile='lab'}={}){
    async function request(body,source,submit){
        if(enabled!==true)throw denied();
        const keys=submit?['reservationId','token','renewalId','csr']:['reservationId','token'];
        if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==keys.length||
            !keys.every(k=>Object.hasOwn(body,k)))throw denied();
        let id,hash,job=null,csr=null,digest=null;
        try{
            id=validateId(body.reservationId);
            address(source,profile);
            hash=renewalHash(body.token);
            if(submit)job=validateId(body.renewalId);
        }catch{throw denied();}
        if(submit){
            try{
                const parsed=canonicalCsr(body.csr);
                csr=parsed.pem;
                digest=createHash('sha256').update(parsed.der).digest('hex');
            }catch{throw new ProvisioningError(400,'INVALID_CSR','CSR inválida.');}
        }
        const result=await pool.query('SELECT public.mkm_renewal_request($1::bigint,$2::inet,$3::bytea,$4::bigint,$5::text,$6::text) AS result',
            [id,source,hash,job,csr,digest]);
        const data=result.rows[0]?.result;
        if(!data)throw denied();
        if(data.status==='csr_conflict')throw new ProvisioningError(409,'CSR_CONFLICT','CSR já vinculada ou indisponível.');
        if(!submit&&data.status==='idle')return {status:'idle'};
        if(!['csr_required','pending','rejected'].includes(data.status)||(submit&&!['pending','rejected'].includes(data.status)))throw Error('INVALID_RENEWAL_RESULT');
        const renewalId=validateId(data.id);
        if(submit&&renewalId!==job)throw Error('INVALID_RENEWAL_RESULT');
        return {status:data.status,id:renewalId};
    }
    return {discover:(body,source)=>request(body,source,false),submit:(body,source)=>request(body,source,true)};
}
module.exports={renewalHash,issueRenewalCredential,createRenewalRequests};
