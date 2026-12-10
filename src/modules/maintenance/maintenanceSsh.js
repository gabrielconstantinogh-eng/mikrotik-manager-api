const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {validateId}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');
const execute=promisify(execFile);
const {deploymentProfile}=require('../../config/deploymentProfile');
const PIN=/^SHA256:[A-Za-z0-9+/]{43}$/;
const TARGET='SELECT public.mkm_maintenance_target($1::bigint) AS result';
function fail(code){throw Object.assign(Error(code),{code});}
function validateTarget(row,id,profile='lab'){
    if(!row||row.reservation_id!==id||typeof row.host_fingerprint!=='string'||!PIN.test(row.host_fingerprint))fail('INVALID_MAINTENANCE_TARGET');
    validateId(row.equipment_id);address(row.host,profile);return row;
}
function validateKnownHosts(text,host,pin,profile='lab'){
    address(host,profile);
    if(typeof pin!=='string'||!PIN.test(pin)||typeof text!=='string'||text.length>4096)fail('INVALID_SSH_PIN');
    const match=/^([^\s]+) ssh-rsa ([A-Za-z0-9+/]+={0,2})\n?$/.exec(text);
    if(!match||match[1]!==host)fail('INVALID_SSH_PIN');
    const blob=Buffer.from(match[2],'base64');
    if(blob.toString('base64')!==match[2]||blob.length<11||blob.readUInt32BE(0)!==7||blob.subarray(4,11).toString('ascii')!=='ssh-rsa')fail('INVALID_SSH_PIN');
    const actual='SHA256:'+createHash('sha256').update(blob).digest('base64').replace(/=+$/,'');
    if(actual!==pin)fail('SSH_PIN_MISMATCH');
}
function trustedDirectory(dir){
    if(typeof dir!=='string'||!path.isAbsolute(dir)||path.normalize(dir)!==dir||!/^\/[A-Za-z0-9_./-]+$/.test(dir)||dir==='/')fail('INVALID_MAINTENANCE_PATH');
    for(let current=dir;;current=path.dirname(current)){
        const stat=fs.lstatSync(current);
        if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==0||(stat.mode&0o022)!==0)fail('INSECURE_MAINTENANCE_DIRECTORY');
        if(current==='/')break;
    }
}
function trustedFile(file,privateKey){
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==0||stat.nlink!==1||
        (privateKey?![0o400,0o440].includes(stat.mode&0o777):(stat.mode&0o022)!==0)||stat.size<1||stat.size>16384)fail('INSECURE_MAINTENANCE_FILE');
}
function loadSshFiles(root,id,host,pin,profile='lab'){
    if(profile==='primary'&&root!==deploymentProfile(profile).maintenanceKeys)fail('INVALID_MAINTENANCE_PATH');
    validateId(id);trustedDirectory(root);const dir=path.join(root,id);trustedDirectory(dir);
    const identity=path.join(dir,'id_ed25519'),knownHosts=path.join(dir,'known_hosts');
    trustedFile(identity,true);trustedFile(knownHosts,false);
    validateKnownHosts(fs.readFileSync(knownHosts,'utf8'),host,pin,profile);
    return {identity,knownHosts};
}
function buildIdentityArgs(host,{identity,knownHosts},profile='lab'){
    address(host,profile);
    for(const file of [identity,knownHosts])if(typeof file!=='string'||!/^\/[A-Za-z0-9_./-]+$/.test(file)||path.normalize(file)!==file)fail('INVALID_MAINTENANCE_PATH');
    return ['-F','/dev/null','-T','-i',identity,
        '-o','IdentitiesOnly=yes','-o','IdentityAgent=none','-o','BatchMode=yes',
        '-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no','-o','PreferredAuthentications=publickey',
        '-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile='+knownHosts,'-o','GlobalKnownHostsFile=/dev/null',
        '-o','UpdateHostKeys=no','-o','HostKeyAlgorithms=rsa-sha2-512,rsa-sha2-256',
        '-o','ConnectTimeout=5','-o','ConnectionAttempts=1','-o','ClearAllForwardings=yes','-o','ForwardAgent=no',
        '-o','ForwardX11=no','-o','PermitLocalCommand=no','-o','ProxyCommand=none','-o','ProxyJump=none',
        '-o','ControlMaster=no','-o','ControlPath=none','-o','LogLevel=ERROR',
        '-b',deploymentProfile(profile).source,'-p','22','mkm-maintenance@'+host,':put [/system identity get name]'];
}
function assertNamespace(stat=fs.statSync,profile='lab'){
    const a=stat('/proc/self/ns/net'),b=stat(deploymentProfile(profile).maintenanceNamespaceHandle);
    if(a.dev!==b.dev||a.ino!==b.ino)fail('INVALID_NAMESPACE');
}
function createMaintenanceSsh(pool,{enabled=false,keyDirectory,profile='lab',loadFiles=loadSshFiles,run=execute,checkNamespace=()=>assertNamespace(undefined,profile)}={}){
    async function probe(id){
        if(enabled!==true)return {status:'disabled'};
        validateId(id);checkNamespace();
        const result=await pool.query(TARGET,[id]);
        const row=result.rows[0]?.result;
        if(!row)return {status:'denied'};
        validateTarget(row,id,profile);
        const files=loadFiles(keyDirectory,id,row.host,row.host_fingerprint,profile);
        let stdout;
        try{({stdout}=await run('/usr/bin/ssh',buildIdentityArgs(row.host,files,profile),{timeout:12000,maxBuffer:8192,encoding:'utf8',env:{PATH:'/usr/bin:/bin',HOME:'/nonexistent',LC_ALL:'C'}}));}
        catch{fail('MAINTENANCE_SSH_FAILED');}
        if(typeof stdout!=='string'||!/^[^\x00-\x1f\x7f]{1,255}\r?\n?$/.test(stdout)||!stdout.trim())fail('INVALID_SSH_IDENTITY');
        // Recheck authorization before reporting success; this is not an atomic
        // revocation of an already established SSH session.
        const current=(await pool.query(TARGET,[id])).rows[0]?.result;
        if(!current||['reservation_id','equipment_id','host','host_fingerprint'].some(k=>row[k]!==current[k]))return {status:'denied'};
        return {status:'ok',reservationId:id};
    }
    return {probe};
}
module.exports={createMaintenanceSsh,validateKnownHosts,loadSshFiles,buildIdentityArgs,assertNamespace};
