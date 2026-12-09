// Physical disposable probe only. No managed CA, no production job, no REST switch.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomBytes,X509Certificate}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {validateId}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');
const {canonicalCsr,createCertificateSigner,fingerprint}=require('../certificates/certificateSigner');
const {loadSshFiles,buildIdentityArgs,assertNamespace}=require('./maintenanceSsh');
const execute=promisify(execFile);
const env={PATH:'/usr/bin:/bin',HOME:'/nonexistent',LC_ALL:'C'};
const targetSql='SELECT public.mkm_maintenance_target($1::bigint) AS result';
const fp=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function requireProbe({host,name,pass,old}){
    address(host);
    if(!/^mkm-ssh-probe-[a-f0-9]{16}$/.test(name)||! /^[a-f0-9]{64}$/.test(pass)||!fp(old))throw Error('INVALID_PROBE_PARAMS');
}
function activeGuard(host,old){
    address(host);
    if(old!==null&&!fp(old))throw Error('INVALID_PROBE_PARAMS');
    return `:if (([/ip service get www-ssl disabled] = true) || ([/ip service get www-ssl port] != 8443) || ([/ip service get www disabled] = false)) do={ :error "MKM_REST_PROFILE"; }; :if ([:len [/ip address find where interface="wg-mkm" and address="${host}/32" and disabled=no]] != 1) do={ :error "MKM_ADDRESS"; }; :local mkActive [/ip service get www-ssl certificate]; :local mkActiveId [/certificate find where name=$mkActive and private-key=yes]; :if ([:len $mkActiveId] != 1) do={ :error "MKM_ACTIVE"; }; :local mkOld [/certificate get $mkActiveId fingerprint]; ${old===null?'':`:if ($mkOld != "${old}") do={ :error "MKM_ACTIVE_CHANGED"; };`}`;
}
function buildProbeCommand(operation,p){
    if(operation==='inspect')return `{ ${activeGuard(p.host,null)} :put ("MKM_ACTIVE=" . $mkOld); }`;
    requireProbe(p);
    const {host,name,pass,old}=p,template=name+'-request',leaf=name+'.crt',guard=activeGuard(host,old);
    if(operation==='generate')return `{ ${guard} :if ([:len [/file find where name="certificate-request.pem" or name="certificate-request_key.pem" or name="${leaf}"]] != 0) do={ :error "MKM_FILES_EXIST"; }; :if ([:len [/certificate find where name="${name}" or name="${template}"]] != 0) do={ :error "MKM_CERT_EXISTS"; }; /certificate add name="${template}" common-name="${host}" subject-alt-name=IP:${host} key-size=2048 key-usage=digital-signature,key-encipherment,tls-server; /certificate create-certificate-request template="${template}" key-passphrase="${pass}"; :local mkCsr [/file get [find where name="certificate-request.pem"] contents]; :if (([:len $mkCsr] < 100) || ([:len $mkCsr] > 8192) || ([:len [/file find where name="certificate-request_key.pem"]] != 1)) do={ :error "MKM_CSR_FAILED"; }; :put "MKM_CSR_BEGIN"; :put $mkCsr; :put "MKM_CSR_END"; }`;
    if(!fp(p.fingerprint)||p.fingerprint===old)throw Error('INVALID_PROBE_CERT');
    if(operation==='import'){
        if(typeof p.certificate!=='string'||p.certificate.length>8192||!/^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n?$/.test(p.certificate))throw Error('INVALID_PROBE_CERT');
        const parsed=new X509Certificate(p.certificate);
        if(fingerprint(parsed)!==p.fingerprint||parsed.ca||!parsed.checkIP(host))throw Error('INVALID_PROBE_CERT');
        const pem=p.certificate.replaceAll('\n','\\n');
        return `{ ${guard} :if ([:len [/file find where name="${leaf}"]] != 0) do={ :error "MKM_LEAF_EXISTS"; }; :if ([:len [/certificate find where name="${name}" or fingerprint="${p.fingerprint}"]] != 0) do={ :error "MKM_CERT_EXISTS"; }; :if (([:len [/file find where name="certificate-request.pem"]] != 1) || ([:len [/file find where name="certificate-request_key.pem"]] != 1)) do={ :error "MKM_FILES_MISSING"; }; /file add name="${leaf}" type=file contents="${pem}"; /certificate import file-name="${leaf}" name="${name}" trusted=no; /certificate import file-name=certificate-request_key.pem passphrase="${pass}"; :if ([:len [/certificate find where name="${name}" and fingerprint="${p.fingerprint}" and private-key=yes and trusted=no]] != 1) do={ :error "MKM_IMPORT_FAILED"; }; :if ([/ip service get www-ssl certificate] != $mkActive) do={ :error "MKM_ACTIVE_CHANGED"; }; :put "MKM_CANDIDATE_OK"; }`;
    }
    if(operation==='cleanup')return `{ ${guard} :local mkCandidate [/certificate find where name="${name}" and fingerprint="${p.fingerprint}" and private-key=yes and trusted=no]; :if (([:len $mkCandidate] != 1) || ($mkActive = "${name}")) do={ :error "MKM_CLEANUP_DENIED"; }; /certificate remove $mkCandidate; :local mkTemplate [/certificate find where name="${template}"]; :if ([:len $mkTemplate] = 1) do={ /certificate remove $mkTemplate; }; :local mkFiles [/file find where name="${leaf}" or name="certificate-request.pem" or name="certificate-request_key.pem"]; :if ([:len $mkFiles] > 0) do={ /file remove $mkFiles; }; :if (([:len [/file find where name="${leaf}" or name="certificate-request.pem" or name="certificate-request_key.pem"]] != 0) || ([:len [/certificate find where name="${name}" or name="${template}"]] != 0)) do={ :error "MKM_CLEANUP_FAILED"; }; :if ([/ip service get www-ssl certificate] != $mkActive) do={ :error "MKM_ACTIVE_CHANGED"; }; :put "MKM_CLEANUP_OK"; }`;
    throw Error('INVALID_PROBE_OPERATION');
}
function marker(output,name){
    if(typeof output!=='string'||output.split(/\r?\n/).filter(l=>l.trim()===name).length!==1)throw Error('PROBE_MARKER_MISSING');
}
function parseCsr(output){
    const lines=output.replaceAll('\r','').split('\n');
    const starts=lines.reduce((a,l,i)=>l.trim()==='MKM_CSR_BEGIN'?[...a,i]:a,[]),ends=lines.reduce((a,l,i)=>l.trim()==='MKM_CSR_END'?[...a,i]:a,[]);
    if(starts.length!==1||ends.length!==1||starts[0]>=ends[0])throw Error('PROBE_CSR_MISSING');
    return canonicalCsr(lines.slice(starts[0]+1,ends[0]).join('\n')).pem;
}
async function runCertificateProbe(pool,{id,keyDirectory,enabled=false,log=()=>{}}){
    if(enabled!==true)throw Error('DISABLED');
    validateId(id);assertNamespace();
    const getTarget=async()=> (await pool.query(targetSql,[id])).rows[0]?.result;
    const target=await getTarget();
    if(!target||target.reservation_id!==id)throw Error('PROBE_DENIED');
    validateId(target.equipment_id);address(target.host);
    const files=loadSshFiles(keyDirectory,id,target.host,target.host_fingerprint);
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mkm-maint-cert-'));
    const params={host:target.host,name:'mkm-ssh-probe-'+randomBytes(8).toString('hex'),pass:randomBytes(32).toString('hex'),old:null};
    async function call(operation){
        const current=await getTarget();
        if(!current||['reservation_id','equipment_id','host','host_fingerprint'].some(k=>target[k]!==current[k]))throw Error('PROBE_DENIED');
        const command=buildProbeCommand(operation,params);
        // No passphrase in process arguments or service logs; remote command visibility
        // on RouterOS is not yet established. This is a disposable credential only.
        if(/[\r\n%]/.test(command))throw Error('INVALID_PROBE_COMMAND');
        const config=path.join(dir,'ssh_config');
        fs.writeFileSync(config,'Host *\n    RemoteCommand '+command+'\n',{mode:0o600});
        const args=buildIdentityArgs(target.host,files);args[1]=config;args.pop();
        try{return (await execute('/usr/bin/ssh',args,{timeout:45000,maxBuffer:32768,encoding:'utf8',env})).stdout;}
        catch{throw Error('PROBE_SSH_FAILED');}
        finally{fs.rmSync(config,{force:true});}
    }
    try{
        const inspected=await call('inspect');
        const active=inspected.replaceAll('\r','').split('\n').map(l=>/^MKM_ACTIVE=([a-f0-9]{64})$/.exec(l.trim())).filter(Boolean);
        if(active.length!==1)throw Error('PROBE_ACTIVE_MISSING');
        params.old=active[0][1];
        // Disposable CA, never imported into RouterOS and never used by monitoring.
        const key=path.join(dir,'ca.key'),cert=path.join(dir,'ca.pem');
        await execute('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','120','-subj','/CN=MKM disposable probe','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign'],{timeout:20000,maxBuffer:32768,env});
        fs.chmodSync(key,0o600);
        const signer=createCertificateSigner({caKeyPath:key,caCertPath:cert,caFingerprint:fingerprint(new X509Certificate(fs.readFileSync(cert)))});
        log('PROBE_OBJECT='+params.name);
        const csr=parseCsr(await call('generate'));
        log('SSH_CSR_OK');
        const issued=await signer.sign(csr,target.host);
        params.certificate=issued.certificate;params.fingerprint=issued.fingerprint;
        log('DISPOSABLE_CA_SIGN_OK');
        marker(await call('import'),'MKM_CANDIDATE_OK');
        log('SSH_CERTIFICATE_IMPORT_OK');
        marker(await call('cleanup'),'MKM_CLEANUP_OK');
        log('SSH_CERTIFICATE_CLEANUP_OK');
        const after=await call('inspect');marker(after,'MKM_ACTIVE='+params.old);
        return {status:'ok',reservationId:id};
    }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
module.exports={buildProbeCommand,parseCsr,marker,runCertificateProbe};
