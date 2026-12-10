const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {X509Certificate,createPublicKey,createHash,randomBytes}=require('node:crypto');
const {address}=require('../wireguard/wireguardAdapter');

const {deploymentProfile}=require('../../config/deploymentProfile');
const DAYS=90, RENEW_DAYS=30, MAX_CSR=8192;
const exec=promisify(execFile);
class CertificateError extends Error {
    constructor(code){super(code);this.code=code;}
}
function sha256(value){return createHash('sha256').update(value).digest('hex');}
function fingerprint(cert){return cert.fingerprint256.replaceAll(':','').toLowerCase();}
function fail(code){throw new CertificateError(code);}
function canonicalCsr(pem){
    if(typeof pem!=='string'||Buffer.byteLength(pem)>MAX_CSR)fail('INVALID_CSR');
    const match=/^-----BEGIN (?:NEW )?CERTIFICATE REQUEST-----\r?\n([A-Za-z0-9+/=\r\n]+)-----END (?:NEW )?CERTIFICATE REQUEST-----\s*$/.exec(pem.trim());
    if(!match)fail('INVALID_CSR');
    const b64=match[1].replace(/[\r\n]/g,''),der=Buffer.from(b64,'base64');
    if(!der.length||der.toString('base64')!==b64)fail('INVALID_CSR');
    return {der,pem:'-----BEGIN CERTIFICATE REQUEST-----\n'+b64.match(/.{1,64}/g).join('\n')+'\n-----END CERTIFICATE REQUEST-----\n'};
}
function secureFile(file,privateFile=false){
    if(typeof file!=='string'||!path.isAbsolute(file)||path.normalize(file)!==file)fail('INVALID_CA_CONFIG');
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o022)!==0||
        ![0,process.getuid()].includes(stat.uid)||(privateFile&&(stat.mode&0o077)!==0))fail('INSECURE_CA_FILE');
    // All ancestors must be trusted and not writable by other accounts.
    // A sticky root-owned /tmp is permitted for isolated labs only by file ownership.
    for(let dir=path.dirname(file);;dir=path.dirname(dir)){
        const s=fs.lstatSync(dir);
        if(!s.isDirectory()||s.isSymbolicLink()||![0,process.getuid()].includes(s.uid)||
            ((s.mode&0o022)!==0 && !(dir==='/tmp'&&s.uid===0&&(s.mode&0o1000))))fail('INSECURE_CA_DIRECTORY');
        if(dir==='/')break;
    }
    return file;
}
async function openssl(args,cwd){
    try{
        return await exec('/usr/bin/openssl',args,{cwd,timeout:8000,maxBuffer:65536,
            env:{PATH:'/usr/bin:/bin',LC_ALL:'C',OPENSSL_CONF:'/dev/null'}});
    }catch{fail('OPENSSL_FAILED');}
}
async function workspace(work){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mkm-csr-'));
    try{return await work(dir);}finally{fs.rmSync(dir,{recursive:true,force:true});}
}
function createCertificateSigner({caCertPath,caKeyPath,caFingerprint,profile='lab'}){
    const selected=deploymentProfile(profile);
    if(profile==='primary'&&(caCertPath!==selected.caCertPath||caKeyPath!==selected.caKeyPath))fail('INVALID_CA_CONFIG');
    secureFile(caCertPath);secureFile(caKeyPath,true);
    const ca=new X509Certificate(fs.readFileSync(caCertPath));
    if(!/^[a-f0-9]{64}$/.test(caFingerprint||'')||fingerprint(ca)!==caFingerprint||
        !ca.ca||!ca.checkIssued(ca)||!ca.verify(ca.publicKey))fail('INVALID_CA');
    function checkCA(){
        secureFile(caCertPath);secureFile(caKeyPath,true);
        const current=new X509Certificate(fs.readFileSync(caCertPath));
        if(fingerprint(current)!==caFingerprint||Date.parse(ca.validFrom)>Date.now()||
            Date.parse(ca.validTo)<Date.now()+(DAYS+1)*86400000)fail('CA_EXPIRED_OR_CHANGED');
    }
    async function prepare(pem){
        const csr=canonicalCsr(pem);
        return workspace(async dir=>{
            fs.writeFileSync(path.join(dir,'request.pem'),csr.pem,{mode:0o600});
            const verified=await openssl(['req','-in','request.pem','-verify','-noout'],dir);
            // OpenSSL 3.0 may report invalid signature without a nonzero exit.
            if(!/^Certificate request self-signature verify OK\s*$/.test(verified.stderr.trim()))fail('INVALID_CSR_SIGNATURE');
            const result=await openssl(['req','-in','request.pem','-pubkey','-noout'],dir);
            const publicKey=createPublicKey(result.stdout);
            const bits=publicKey.asymmetricKeyDetails?.modulusLength;
            if(publicKey.asymmetricKeyType!=='rsa'||![2048,3072,4096].includes(bits)||
                publicKey.asymmetricKeyDetails.publicExponent!==65537n)fail('UNSUPPORTED_CSR_KEY');
            return {pem:csr.pem,csrHash:sha256(csr.der),
                spkiHash:sha256(publicKey.export({type:'spki',format:'der'}))};
        });
    }
    async function sign(pem,host){
        address(host,profile);
        checkCA();
        const prepared=await prepare(pem);
        return workspace(async dir=>{
            fs.writeFileSync(path.join(dir,'request.pem'),prepared.pem,{mode:0o600});
            fs.writeFileSync(path.join(dir,'leaf.cnf'),[
                '[leaf]','basicConstraints=critical,CA:FALSE',
                'keyUsage=critical,digitalSignature,keyEncipherment',
                'extendedKeyUsage=serverAuth','subjectKeyIdentifier=hash',
                'authorityKeyIdentifier=keyid,issuer','subjectAltName=IP:'+host,''
            ].join('\n'),{mode:0o600});
            const serial=randomBytes(20);serial[0]=(serial[0]&0x7f)|1;
            await openssl(['x509','-req','-in','request.pem','-CA',caCertPath,'-CAkey',caKeyPath,
                '-passin','pass:','-set_serial','0x'+serial.toString('hex'),'-days',String(DAYS),
                '-sha256','-subj','/CN='+host,'-copy_extensions','none','-extfile','leaf.cnf',
                '-extensions','leaf','-out','leaf.pem'],dir);
            await openssl(['verify','-CAfile',caCertPath,'-no-CApath','-no-CAstore',
                '-purpose','sslserver','-verify_ip',host,'leaf.pem'],dir);
            const certificate=fs.readFileSync(path.join(dir,'leaf.pem'),'utf8');
            const cert=new X509Certificate(certificate);
            if(cert.ca||cert.subjectAltName!=='IP Address:'+host||!cert.checkIP(host)||
                !cert.checkIssued(ca)||!cert.verify(ca.publicKey)||
                sha256(cert.publicKey.export({type:'spki',format:'der'}))!==prepared.spkiHash)fail('INVALID_ISSUED_CERTIFICATE');
            return {certificate,csrHash:prepared.csrHash,spkiHash:prepared.spkiHash,
                fingerprint:fingerprint(cert),serial:cert.serialNumber.toLowerCase(),
                notBefore:new Date(cert.validFrom).toISOString(),notAfter:new Date(cert.validTo).toISOString()};
        });
    }
    return {prepare,sign};
}
module.exports={createCertificateSigner,CertificateError,canonicalCsr,fingerprint,DAYS,RENEW_DAYS};
