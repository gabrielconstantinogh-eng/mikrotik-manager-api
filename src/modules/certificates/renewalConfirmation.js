const {validateId}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');
const {decryptPassword}=require('../../shared/security/credentialEncryptionService');
const {RouterOSRestClient}=require('../../integrations/routeros/routerosRestClient');
const CANDIDATE='SELECT public.mkm_renewal_verify_candidate($1::bigint,$2::bigint) AS result';
const CONFIRM='SELECT public.mkm_renewal_confirm($1::bigint,$2::bigint,$3::text,$4::text,$5::timestamptz) AS result';
const fingerprint=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function bytes(v,length){
    if(typeof v!=='string'||! /^(?:[a-f0-9]{2})+$/.test(v)||v.length>8192||(length&&v.length!==2*length))throw Error('INVALID_RENEWAL_CANDIDATE');
    return Buffer.from(v,'hex');
}
function validateCandidate(v,id,job,profile){
    if(!v||v.reservation_id!==id||v.renewal_id!==job||!fingerprint(v.snapshot)||!fingerprint(v.fingerprint)||
       !fingerprint(v.previous_fingerprint)||v.fingerprint===v.previous_fingerprint||v.username!=='mkm-monitor')throw Error('INVALID_RENEWAL_CANDIDATE');
    validateId(v.equipment_id);validateId(v.new_certificate_id);validateId(v.previous_certificate_id);address(v.host,profile);
    if(v.previous_certificate_id===v.new_certificate_id)throw Error('INVALID_RENEWAL_CANDIDATE');
}
function createRenewalConfirmation(pool,{enabled=false,profile=process.env.MKM_DEPLOYMENT_PROFILE ?? 'lab',decrypt=decryptPassword,createClient=c=>new RouterOSRestClient(c),now=Date.now,onDiagnostic=()=>{}}={}){
    async function candidate(id,job){return (await pool.query(CANDIDATE,[id,job])).rows[0]?.result??null;}
    async function confirm(id,job){
        if(enabled!==true)return {status:'disabled'};
        validateId(id);validateId(job);
        const initial=await candidate(id,job);
        if(!initial)return {status:'not_ready'};
        validateCandidate(initial,id,job,profile);
        const started=now();
        let phase='DECRYPT';
        try{
            const password=decrypt({ciphertext:bytes(initial.ciphertext),nonce:bytes(initial.nonce,12),authTag:bytes(initial.auth_tag,16)});
            phase='TLS_CLIENT';
            const router=createClient({host:initial.host,port:8443,username:initial.username,password,transport:'isolated',...(profile==='primary'?{profile}:{}),equipmentId:initial.equipment_id,
                async getCertificateFingerprints(){
                    const current=await candidate(id,job);
                    // Never accept the old leaf, even during the overlap.
                    return current?.snapshot===initial.snapshot&&current.fingerprint===initial.fingerprint?[initial.fingerprint]:[];
                }});
            phase='TLS_IDENTITY';
            const raw=await router.getIdentity();
            const item=Array.isArray(raw)&&raw.length===1?raw[0]:raw;
            if(!item||Array.isArray(item)||typeof item.name!=='string'||!item.name.trim()||item.name.length>255||/[\x00-\x1f\x7f]/.test(item.name))throw Error('INVALID_IDENTITY');
            phase='TLS_RESOURCES';
            const resources=await router.getResources();
            const cpu=resources?.['cpu-load'];
            if((typeof cpu!=='number'&&typeof cpu!=='string')||String(cpu).trim()===''||!Number.isFinite(Number(cpu))||Number(cpu)<0||Number(cpu)>100)throw Error('INVALID_RESOURCES');
        }catch{onDiagnostic(phase);return {status:'verification_failed'};}
        const elapsed=now()-started;
        if(elapsed<0||elapsed>30000){onDiagnostic('STALE_OBSERVATION');return {status:'verification_failed'};}
        // DB rechecks snapshot and freshness under locks; no network in transaction.
        const result=(await pool.query(CONFIRM,[id,job,initial.snapshot,initial.fingerprint,new Date(started).toISOString()])).rows[0]?.result;
        if(!['confirmed','already_confirmed','ineligible'].includes(result))throw Error('INVALID_RENEWAL_CONFIRMATION_RESULT');
        return {status:result};
    }
    return {confirm};
}
module.exports={createRenewalConfirmation};
