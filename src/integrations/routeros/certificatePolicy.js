const tls=require('node:tls');
function normalizeFingerprints(rows){
    if(!Array.isArray(rows)||rows.length<1||rows.length>2||
        rows.some(v=>typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))){
        const error=new Error('Nenhum certificado gerenciado autorizado.');
        error.code='ERR_TLS_MKM_CERTIFICATE_POLICY';
        throw error;
    }
    return new Set(rows);
}
function verifyManagedCertificate(host,cert,allowed){
    const mismatch=tls.checkServerIdentity(host,cert);
    if(mismatch)return mismatch;
    const fingerprint=String(cert.fingerprint256||'').replaceAll(':','').toLowerCase();
    if(!allowed.has(fingerprint)){
        const error=new Error('Certificado gerenciado não autorizado.');
        error.code='ERR_TLS_MKM_CERTIFICATE_REVOKED';
        return error;
    }
}
module.exports={normalizeFingerprints,verifyManagedCertificate};
