const {validateId}=require('../provisioning/provisioningValidation');
const {CertificateError,RENEW_DAYS}=require('./certificateSigner');

function error(code){throw new CertificateError(code);}
const columns='id::text AS id,reservation_id::text AS reservation_id,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,revoked_at';
async function transaction(pool,reservationId,work){
    const client=await pool.connect();
    try{
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout='5s'");
        await client.query('SELECT pg_advisory_xact_lock(704008,hashtext($1))',[reservationId]);
        const result=await work(client);
        await client.query('COMMIT');
        return result;
    }catch(e){try{await client.query('ROLLBACK');}catch{}throw e;}
    finally{client.release();}
}
async function eligible(client,id){
    const r=await client.query(
        "SELECT host(r.address) AS address FROM provisioning_reservations r JOIN provisioning_wireguard_peers w ON w.reservation_id=r.id JOIN provisioning_address_pool p ON p.address=r.address WHERE r.id=$1 AND r.state='key_received' AND w.desired_state='present' AND w.observed_state='installed' AND p.enabled",
        [id]);
    if(!r.rows[0])error('CERTIFICATE_RESERVATION_INELIGIBLE');
    return r.rows[0].address;
}
async function audit(client,actorId,action,id,details){
    await client.query("INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,details) VALUES($1,$2,'provisioning',$3,$4::jsonb)",
        [actorId,action,id,JSON.stringify(details)]);
}
function createCertificateService(pool,signer){
    // Trusted internal operator contract. No HTTP endpoint, no proof of
    // WireGuard possession yet. CSR verification proves possession of TLS key only.
    async function issue({reservationId,actorId,csr}){
        validateId(reservationId);validateId(actorId);
        const prepared=await signer.prepare(csr);
        return transaction(pool,reservationId,async client=>{
            const host=await eligible(client,reservationId);
            const previous=await client.query(
                'SELECT '+columns+',csr_sha256,spki_sha256 FROM provisioning_certificates WHERE reservation_id=$1 ORDER BY not_after DESC',
                [reservationId]);
            const now=Date.now();
            const same=previous.rows.find(r=>r.csr_sha256===prepared.csrHash);
            if(same){
                if(same.revoked_at||Date.parse(same.not_after)<=now)error('CERTIFICATE_CSR_REUSED');
                return same;
            }
            const active=previous.rows.filter(r=>!r.revoked_at&&Date.parse(r.not_after)>now);
            if(active.length>=2)error('CERTIFICATE_ROTATION_PENDING');
            if(active.length===1&&Date.parse(active[0].not_after)>now+RENEW_DAYS*86400000)
                error('CERTIFICATE_RENEWAL_TOO_EARLY');
            if(previous.rows.some(r=>r.spki_sha256===prepared.spkiHash))error('CERTIFICATE_KEY_REUSED');
            const signed=await signer.sign(prepared.pem,host);
            if(signed.csrHash!==prepared.csrHash||signed.spkiHash!==prepared.spkiHash)error('CERTIFICATE_SIGNER_MISMATCH');
            if(await eligible(client,reservationId)!==host)error('CERTIFICATE_RESERVATION_INELIGIBLE');
            const inserted=await client.query(
                'INSERT INTO provisioning_certificates(reservation_id,csr_sha256,spki_sha256,fingerprint_sha256,serial_hex,certificate_pem,not_before,not_after,issued_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING '+columns,
                [reservationId,signed.csrHash,signed.spkiHash,signed.fingerprint,signed.serial,signed.certificate,signed.notBefore,signed.notAfter,actorId]);
            await audit(client,actorId,'provisioning.certificate_issued',reservationId,{fingerprint:signed.fingerprint,serial:signed.serial});
            return inserted.rows[0];
        });
    }
    async function revoke({reservationId,certificateId,actorId}){
        validateId(reservationId);validateId(certificateId);validateId(actorId);
        return transaction(pool,reservationId,async client=>{
            const result=await client.query('UPDATE provisioning_certificates SET revoked_at=clock_timestamp(),revoked_by=$3 WHERE id=$1 AND reservation_id=$2 AND revoked_at IS NULL RETURNING '+columns,
                [certificateId,reservationId,actorId]);
            if(!result.rows[0])return null;
            await audit(client,actorId,'provisioning.certificate_revoked',reservationId,{fingerprint:result.rows[0].fingerprint_sha256});
            return result.rows[0];
        });
    }
    async function due(){
        const result=await pool.query("SELECT id,reservation_id,not_after FROM (SELECT DISTINCT ON (c.reservation_id) c.id::text AS id,c.reservation_id::text AS reservation_id,c.not_after FROM provisioning_certificates c JOIN provisioning_reservations r ON r.id=c.reservation_id JOIN provisioning_wireguard_peers w ON w.reservation_id=r.id JOIN provisioning_address_pool p ON p.address=r.address WHERE c.revoked_at IS NULL AND r.state='key_received' AND w.desired_state='present' AND p.enabled ORDER BY c.reservation_id,c.not_after DESC) latest WHERE not_after<=clock_timestamp()+interval '30 days' ORDER BY not_after LIMIT 251");
        return result.rows;
    }
    return {issue,revoke,due};
}
module.exports={createCertificateService};
