const {validateId,ProvisioningError}=require('../provisioning/provisioningValidation');
const {decryptPassword}=require('../../shared/security/credentialEncryptionService');
const {RouterOSRestClient}=require('../../integrations/routeros/routerosRestClient');
const {normalizeResources,buildMetrics,storeResourceMetrics}=require('../monitoring/collectors/resourceCollector');
const {address}=require('../wireguard/wireguardAdapter');

const MAX_CONCURRENT=4;
function conflict(code){return new ProvisioningError(409,code,'Reserva indisponível para ativação.');}
const candidateSql=
    "SELECT r.name,r.description,host(r.address) AS host,k.username,k.password_ciphertext,k.password_nonce,k.password_auth_tag,c.id::text AS certificate_id,c.fingerprint_sha256 FROM provisioning_reservations r JOIN provisioning_bootstrap_sessions s ON s.reservation_id=r.id JOIN provisioning_bootstrap_credentials k ON k.reservation_id=r.id JOIN provisioning_bootstrap_csrs j ON j.reservation_id=r.id JOIN provisioning_certificates c ON c.id=j.certificate_id AND c.reservation_id=r.id AND c.csr_sha256=j.csr_sha256 JOIN provisioning_wireguard_peers w ON w.reservation_id=r.id JOIN provisioning_address_pool p ON p.address=r.address WHERE r.id=$1 AND r.state='key_received' AND s.proven_at IS NOT NULL AND s.aborted_at IS NULL AND s.expires_at>clock_timestamp() AND j.reported_at IS NOT NULL AND j.rejected_at IS NULL AND c.revoked_at IS NULL AND c.not_before<=clock_timestamp() AND c.not_after>clock_timestamp() AND w.desired_state='present' AND w.observed_state='installed' AND p.enabled AND NOT EXISTS(SELECT 1 FROM equipments e WHERE e.provisioning_reservation_id=r.id) AND NOT EXISTS(SELECT 1 FROM provisioning_activations a WHERE a.reservation_id=r.id)";
async function candidate(db,id,lock=false){
    const result=await db.query(candidateSql+(lock?' FOR SHARE OF r,k,j,c,w,p':''),[id]);
    return result.rows[0]??null;
}
async function receipt(db,id){
    const result=await db.query("SELECT a.reservation_id::text AS reservation_id,a.equipment_id::text AS equipment_id,a.identity,a.activated_at,a.first_collected_at FROM provisioning_activations a WHERE a.reservation_id=$1 AND a.equipment_id IS NOT NULL AND EXISTS(SELECT 1 FROM provisioning_reservations r JOIN provisioning_wireguard_peers w ON w.reservation_id=r.id WHERE r.id=a.reservation_id AND r.state='key_received' AND w.desired_state='present')",[id]);
    return result.rows[0]?{status:'active',...result.rows[0]}:null;
}
function sameCandidate(a,b){
    return b&&['host','username','certificate_id','fingerprint_sha256'].every(k=>a[k]===b[k])&&
        ['password_ciphertext','password_nonce','password_auth_tag'].every(k=>Buffer.isBuffer(a[k])&&Buffer.isBuffer(b[k])&&a[k].equals(b[k]));
}
function createActivationService(pool,{
    decrypt=decryptPassword,createClient=credentials=>new RouterOSRestClient(credentials),
    storeMetrics=storeResourceMetrics, profile=process.env.MKM_DEPLOYMENT_PROFILE ?? 'lab'
}={}){
    const inFlight=new Map();
    async function perform(id,actorId){
        const already=await receipt(pool,id);
        if(already)return already;
        const initial=await candidate(pool,id);
        if(!initial){const completed=await receipt(pool,id);if(completed)return completed;throw conflict('ACTIVATION_NOT_READY');}
        let identity,metrics,collectedAt;
        try{
            address(initial.host,profile);
            const password=decrypt({ciphertext:initial.password_ciphertext,nonce:initial.password_nonce,authTag:initial.password_auth_tag});
            const router=createClient({host:initial.host,port:8443,username:initial.username,password,
                transport:'isolated',equipmentId:id,activation:true,
                async getCertificateFingerprints(){
                    const current=await candidate(pool,id);
                    return sameCandidate(initial,current)?[initial.fingerprint_sha256]:[];
                }});
            const rawIdentity=await router.getIdentity();
            const item=Array.isArray(rawIdentity)&&rawIdentity.length===1?rawIdentity[0]:rawIdentity;
            if(!item||Array.isArray(item)||typeof item.name!=='string'||!item.name.trim()||
                item.name.length>255||/[\x00-\x1f\x7f]/.test(item.name))throw Error('INVALID_IDENTITY');
            identity=item.name.trim();
            const raw=await router.getResources();
            const cpu=raw?.['cpu-load'];
            if((typeof cpu!=='number'&&typeof cpu!=='string')||String(cpu).trim()===''||
                !Number.isFinite(Number(cpu))||Number(cpu)<0||Number(cpu)>100)throw Error('INVALID_RESOURCES');
            const resources=normalizeResources(raw);
            metrics=buildMetrics(resources);
            if(!metrics.some(m=>m.type==='cpu_load'))throw Error('INVALID_RESOURCES');
            collectedAt=new Date().toISOString();
        }catch(error){
            const completed=await receipt(pool,id);
            if(completed)return completed;
            const codes=new Set(['AUTH_ERROR','CONNECTION_ERROR','REQUEST_TIMEOUT','MONITOR_TRANSPORT_DENIED','MONITOR_TRANSPORT_UNAVAILABLE','MONITOR_TRANSPORT_TIMEOUT','ERR_TLS_MKM_CERTIFICATE_POLICY','ERR_TLS_MKM_CERTIFICATE_REVOKED','ERR_TLS_CERT_ALTNAME_INVALID','DEPTH_ZERO_SELF_SIGNED_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE','CERT_HAS_EXPIRED']);
            throw new ProvisioningError(502,codes.has(error.code)?error.code:'ACTIVATION_VERIFICATION_FAILED','Não foi possível verificar TLS, REST e recursos do equipamento.');
        }
        const client=await pool.connect();
        try{
            await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
            await client.query("SET LOCAL lock_timeout='5s'");
            // Match reservation engine order. No network work inside transaction.
            await client.query('LOCK TABLE equipments IN SHARE ROW EXCLUSIVE MODE');
            await client.query('SELECT reservation_id FROM provisioning_bootstrap_sessions WHERE reservation_id=$1 FOR UPDATE',[id]);
            const existing=await receipt(client,id);
            if(existing){await client.query('COMMIT');return existing;}
            // The primary schema grants only the scoped row-lock function, not
            // UPDATE on bootstrap credentials, CSR or certificate metadata.
            if(profile==='primary'){
                const locked=await client.query('SELECT public.mkm_activation_lock_candidate($1::bigint) AS locked',[id]);
                if(locked.rows[0]?.locked!==true)throw conflict('ACTIVATION_CHANGED');
            }
            const current=await candidate(client,id,profile!=='primary');
            if(!sameCandidate(initial,current)||Date.now()-Date.parse(collectedAt)>30000)throw conflict('ACTIVATION_CHANGED');
            const inserted=await client.query(
                "INSERT INTO equipments(name,host,username,description,provisioning_reservation_id) VALUES($1,$2,'managed',$3,$4) RETURNING id::text AS id",
                [current.name,current.host,current.description,id]);
            const equipmentId=inserted.rows[0].id;
            await client.query("INSERT INTO monitoring_settings(equipment_id,enabled,rest_port,username,password_ciphertext,password_nonce,password_auth_tag,status,last_check_at,last_success_at) VALUES($1,true,8443,$2,$3,$4,$5,'online',$6,$6)",
                [equipmentId,current.username,current.password_ciphertext,current.password_nonce,current.password_auth_tag,collectedAt]);
            const stored=await storeMetrics(client,equipmentId,metrics,collectedAt);
            if(stored<1)throw Error('ACTIVATION_NO_METRICS');
            await client.query("INSERT INTO provisioning_activations(reservation_id,equipment_id,certificate_id,identity,first_collected_at,activated_by) VALUES($1,$2,$3,$4,$5,$6)",
                [id,equipmentId,current.certificate_id,identity,collectedAt,actorId]);
            await client.query("DELETE FROM provisioning_bootstrap_credentials WHERE reservation_id=$1",[id]);
            await client.query("INSERT INTO audit_logs(actor_user_id,action,entity_type,entity_id,details) VALUES($1,'provisioning.activated','provisioning',$2,$3::jsonb)",
                [actorId,id,JSON.stringify({equipment_id:equipmentId,certificate_id:current.certificate_id,metrics_stored:stored})]);
            const result=await receipt(client,id);
            await client.query('COMMIT');
            return result;
        }catch(error){
            try{await client.query('ROLLBACK');}catch{}
            throw error;
        }finally{client.release();}
    }
    async function activate(id,actorId){
        validateId(id);validateId(actorId);
        if(inFlight.has(id))return inFlight.get(id);
        if(inFlight.size>=MAX_CONCURRENT)throw new ProvisioningError(429,'ACTIVATION_BUSY','Muitas ativações simultâneas.');
        const pending=perform(id,actorId);
        inFlight.set(id,pending);
        try{return await pending;}finally{inFlight.delete(id);}
    }
    return {activate};
}
module.exports={createActivationService};
