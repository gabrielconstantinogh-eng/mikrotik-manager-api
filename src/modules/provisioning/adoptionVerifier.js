const {validateId}=require('./provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');
const CANDIDATE='SELECT public.mkm_adoption_candidate($1::bigint,$2::bigint) AS result';
const COMMIT='SELECT public.mkm_adoption_commit($1::bigint,$2::bigint,$3::text,$4::text,$5::double precision,$6::timestamptz) AS result';
const fp=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function bytes(v,n){if(typeof v!=='string'||v.length!==n*2||! /^(?:[a-f0-9]{2})+$/.test(v))throw Error('INVALID_CANDIDATE');return Buffer.from(v,'hex');}
function valid(v,id){if(!v||v.reservation_id!==id||!fp(v.snapshot)||!fp(v.fingerprint)||v.username!=='mkm-monitor'||typeof v.identity!=='string'||!v.identity.trim()||v.identity.length>255||/[\x00-\x1f\x7f]/.test(v.identity))throw Error('INVALID_CANDIDATE');validateId(v.equipment_id);validateId(v.certificate_id);address(v.host);}
async function adopt(pool,id,actor,{enabled=false,decrypt,createClient,now=Date.now}={}){
 if(enabled!==true)return {status:'disabled'};
 validateId(id);validateId(actor);
 const read=async()=> (await pool.query(CANDIDATE,[id,actor])).rows[0]?.result??null;
 const v=await read();if(!v)return {status:'not_ready'};valid(v,id);
 const started=now();let identity,cpu;
 try{
  const password=decrypt({ciphertext:bytes(v.ciphertext,43),nonce:bytes(v.nonce,12),authTag:bytes(v.auth_tag,16)});
  const router=createClient({host:v.host,port:8443,username:v.username,password,transport:'isolated',equipmentId:id,activation:true,async getCertificateFingerprints(){const fresh=await read();return fresh?.snapshot===v.snapshot&&fresh.fingerprint===v.fingerprint?[v.fingerprint]:[];}});
  const raw=await router.getIdentity();const item=Array.isArray(raw)&&raw.length===1?raw[0]:raw;identity=item?.name;
  if(typeof identity!=='string'||identity.trim()!==v.identity)throw Error('IDENTITY_MISMATCH');identity=identity.trim();
  const value=(await router.getResources())?.['cpu-load'];if(!['string','number'].includes(typeof value)||String(value).trim()===''||!Number.isFinite(Number(value))||Number(value)<0||Number(value)>100)throw Error('INVALID_CPU');cpu=Number(value);
 }catch{return {status:'verification_failed'};}
 const elapsed=now()-started;if(elapsed<0||elapsed>30000)return {status:'verification_failed'};
 const result=(await pool.query(COMMIT,[id,actor,v.snapshot,identity,cpu,new Date(started).toISOString()])).rows[0]?.result;
 if(!['adopted','denied','busy'].includes(result))throw Error('ADOPTION_UNKNOWN');
 return {status:result,equipmentId:v.equipment_id};
}
module.exports={adopt};
