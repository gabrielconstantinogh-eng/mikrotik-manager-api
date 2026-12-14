const {validateId,hashToken,ProvisioningError}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');
const {publicKey}=require('./enrollmentContract');
function createEnrollmentProof(pool,{profile=process.env.MKM_DEPLOYMENT_PROFILE ?? 'lab'}={}){
 return async ({id,proofToken},source)=>{
  validateId(id); const hash=hashToken(proofToken);
  try{address(source,profile);}catch{throw new ProvisioningError(403,'ENROLLMENT_DENIED','Matrícula não autorizada.');}
  const row=(await pool.query('SELECT public.mkm_enrollment_public($1::bigint,$2::inet,$3::bytea) AS result',[id,source,hash])).rows[0]?.result;
  if(!row)throw new ProvisioningError(403,'ENROLLMENT_DENIED','Matrícula não autorizada.');
  if(row.status==='pending')return {status:'pending'};
  if(row.status==='key_ready')return {status:'key_ready',publicKey:publicKey(row.publicKey)};
  throw Error('INVALID_ENROLLMENT_RESPONSE');
 };
}
module.exports={createEnrollmentProof};
