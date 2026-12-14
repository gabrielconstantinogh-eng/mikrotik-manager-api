const {validateId,ProvisioningError}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');
const {renewalHash}=require('./renewalRequests');
function denied(){return new ProvisioningError(403,'RENEWAL_DENIED','Renovação não autorizada.');}
function createRenewalDelivery(pool,{enabled=false,profile='lab'}={}){
    async function poll(body,source){
        if(enabled!==true||!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==3||
            !['reservationId','renewalId','token'].every(k=>Object.hasOwn(body,k)))throw denied();
        let id,job,hash;
        try{id=validateId(body.reservationId);job=validateId(body.renewalId);address(source,profile);hash=renewalHash(body.token);}
        catch{throw denied();}
        const result=await pool.query('SELECT public.mkm_renewal_poll($1::bigint,$2::inet,$3::bytea,$4::bigint) AS result',[id,source,hash,job]);
        const data=result.rows[0]?.result;
        if(!data)throw denied();
        if(data.id!==job)throw Error('INVALID_RENEWAL_RESULT');
        if(['pending','rejected'].includes(data.status))return {status:data.status,id:job};
        if(data.status!=='certificate_ready'||typeof data.certificate!=='string'||data.certificate.length<100||data.certificate.length>16384||
            !data.certificate.startsWith('-----BEGIN CERTIFICATE-----\n')||!data.certificate.trimEnd().endsWith('-----END CERTIFICATE-----')||
            typeof data.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(data.fingerprint))throw Error('INVALID_RENEWAL_RESULT');
        return {status:data.status,id:job,certificate:data.certificate,fingerprint:data.fingerprint};
    }
    return {poll};
}
module.exports={createRenewalDelivery};
