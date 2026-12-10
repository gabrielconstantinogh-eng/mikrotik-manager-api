const {validateId,hashToken,validatePublicKey,ProvisioningError}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');
function denied(){return new ProvisioningError(403,'BOOTSTRAP_DENIED','Ativação não autorizada.');}
async function transaction(pool,work){
    const client=await pool.connect();
    try{
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout='5s'");
        const result=await work(client);
        await client.query('COMMIT');
        return result;
    }catch(e){try{await client.query('ROLLBACK');}catch{}throw e;}
    finally{client.release();}
}
function createBootstrapService(pool,{hubPublicKey,profile='lab'}){
    validatePublicKey(hubPublicKey);
    async function claim({id,token,proofToken,publicKey}){
        validateId(id);
        const hash=hashToken(token),proofHash=hashToken(proofToken);
        validatePublicKey(publicKey);
        if(token===proofToken||publicKey===hubPublicKey)throw denied();
        try{
            return await transaction(pool,async client=>{
                const result=await client.query(
                    "UPDATE provisioning_reservations r SET state='key_received',token_hash=NULL,public_key=$3,key_received_at=clock_timestamp() WHERE r.id=$1 AND r.token_hash=$2 AND r.state='reserved' AND r.token_expires_at>clock_timestamp() AND EXISTS(SELECT 1 FROM provisioning_address_pool p WHERE p.address=r.address AND p.enabled) RETURNING r.id::text AS id,host(r.address) AS address",
                    [id,hash,publicKey]);
                if(!result.rows[0])throw denied();
                try{address(result.rows[0].address,profile);}catch{throw denied();}
                await client.query('INSERT INTO provisioning_wireguard_peers(reservation_id) VALUES($1)',[id]);
                await client.query("INSERT INTO provisioning_bootstrap_sessions(reservation_id,proof_hash,expires_at) VALUES($1,$2,clock_timestamp()+interval '15 minutes')",[id,proofHash]);
                await client.query("INSERT INTO audit_logs(action,entity_type,entity_id,details) VALUES('provisioning.bootstrap_claimed','provisioning',$1,'{}'::jsonb)",[id]);
                return {status:'claimed',...result.rows[0]};
            });
        }catch(e){if(e.code==='23505')throw denied();throw e;}
    }
    async function status(id){
        validateId(id);
        const result=await pool.query(
            "SELECT r.id::text AS id,host(r.address) AS address,r.state,w.desired_state,w.observed_state,b.expires_at,b.proven_at,b.aborted_at,j.reported_at,a.equipment_id::text AS equipment_id,a.activated_at,CASE WHEN r.state='retired' THEN 'retired' WHEN a.reservation_id IS NOT NULL AND w.desired_state='absent' THEN 'isolating' WHEN a.reservation_id IS NOT NULL THEN 'active' WHEN b.aborted_at IS NOT NULL OR w.desired_state='absent' THEN 'aborted' WHEN b.expires_at<=clock_timestamp() AND NOT EXISTS(SELECT 1 FROM equipments e WHERE e.provisioning_reservation_id=r.id) THEN 'expired' WHEN j.reported_at IS NOT NULL THEN 'rest_reported' WHEN j.rejected_at IS NOT NULL THEN 'csr_rejected' WHEN j.certificate_id IS NOT NULL THEN 'certificate_ready' WHEN j.reservation_id IS NOT NULL THEN 'csr_pending' WHEN b.proven_at IS NOT NULL THEN 'tunnel_proven' WHEN w.observed_state='installed' THEN 'peer_installed' WHEN b.reservation_id IS NOT NULL THEN 'claimed' WHEN r.state='cancelled' THEN 'cancelled' WHEN r.state='reserved' AND r.token_expires_at<=clock_timestamp() THEN 'expired' ELSE r.state END AS status FROM provisioning_reservations r LEFT JOIN provisioning_wireguard_peers w ON w.reservation_id=r.id LEFT JOIN provisioning_bootstrap_sessions b ON b.reservation_id=r.id LEFT JOIN provisioning_bootstrap_csrs j ON j.reservation_id=r.id LEFT JOIN provisioning_activations a ON a.reservation_id=r.id WHERE r.id=$1",[id]);
        return result.rows[0]??null;
    }
    async function abort(id,actorId){
        validateId(id);validateId(actorId);
        return transaction(pool,async client=>{
            await client.query('SELECT reservation_id FROM provisioning_bootstrap_sessions WHERE reservation_id=$1 FOR UPDATE',[id]);
            const result=await client.query("UPDATE provisioning_bootstrap_sessions SET aborted_at=clock_timestamp() WHERE reservation_id=$1 AND aborted_at IS NULL AND NOT EXISTS(SELECT 1 FROM equipments e WHERE e.provisioning_reservation_id=$1) RETURNING reservation_id",[id]);
            if(!result.rowCount)return false;
            await client.query("UPDATE provisioning_wireguard_peers SET desired_state='absent' WHERE reservation_id=$1 AND desired_state='present'",[id]);
            await client.query("INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,details) VALUES($1,'provisioning.bootstrap_aborted','provisioning',$2,'{}'::jsonb)",[actorId,id]);
            return true;
        });
    }
    return {claim,status,abort};
}
function createProofService(pool,{profile=process.env.MKM_DEPLOYMENT_PROFILE ?? 'lab'}={}){
    return async ({id,proofToken},source)=>{
        validateId(id);
        const hash=hashToken(proofToken);
        try{address(source,profile);}catch{throw denied();}
        const result=await pool.query('SELECT public.mkm_bootstrap_prove($1::bigint,$2::inet,$3::bytea) AS proven',[id,source,hash]);
        if(result.rows[0]?.proven!==true)throw denied();
        return {status:'tunnel_proven'};
    };
}
module.exports={createBootstrapService,createProofService};
