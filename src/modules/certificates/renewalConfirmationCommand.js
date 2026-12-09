const {validateId}=require('../provisioning/provisioningValidation');
const statuses=new Set(['confirmed','already_confirmed','ineligible','not_ready','verification_failed']);

// Trusted, local, explicit one-job command. The caller supplies a pool using the
// existing monitor/API credentials, with separately authorized SET ROLE membership.
async function runConfirmationCommand({args,env,openPool,createConfirmation}){
    if(env.MKM_CERT_RENEWAL_CONFIRM_ENABLED!=='1')throw Error('DISABLED');
    if(!Array.isArray(args)||args.length!==2)throw Error('INVALID_ARGS');
    const [id,job]=args;validateId(id);validateId(job);
    const pool=await openPool();
    let client;
    try{
        client=await pool.connect();
        await client.query('SET ROLE mkm_certificate_verifier');
        const result=await createConfirmation(client,{enabled:true}).confirm(id,job);
        if(!statuses.has(result?.status))throw Error('INVALID_RENEWAL_CONFIRMATION_RESULT');
        return {status:result.status};
    }finally{
        try{if(client)client.release(true);}finally{await pool.end();}
    }
}
module.exports={runConfirmationCommand};
