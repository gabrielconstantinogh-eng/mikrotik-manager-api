'use strict';
// Root-only, explicit deployment step; never print or pass the secret in argv.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const dotenv=require('dotenv');
function readProtected(file,owner){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const s=fs.fstatSync(fd);
  if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.size>65536||(owner!==undefined&&s.uid!==owner))throw Error('UNSAFE_CONFIG_FILE');
  return fs.readFileSync(fd,'utf8');
 }finally{fs.closeSync(fd);}
}
function configure(source,destination){
 const key=dotenv.parse(source).EQUIPMENT_ENCRYPTION_KEY;
 if(typeof key!=='string'||Buffer.from(key,'base64').length!==32||Buffer.from(key,'base64').toString('base64')!==key)throw Error('INVALID_SOURCE_KEY');
 const current=dotenv.parse(destination);
 if(current.MKM_DEPLOYMENT_PROFILE!=='primary'||current.MKM_VERIFY_DB_NAME!=='mikrotik_manager')throw Error('WRONG_VERIFIER_PROFILE');
 const definitions=destination.split(/\r?\n/).filter(line=>/^\s*(?:export\s+)?EQUIPMENT_ENCRYPTION_KEY\s*=/.test(line));
 if(definitions.length>1)throw Error('DUPLICATE_VERIFIER_KEY');
 if(definitions.length){
  if(current.EQUIPMENT_ENCRYPTION_KEY!==key)throw Error('VERIFIER_KEY_MISMATCH');
  return null;
 }
 if(Object.hasOwn(current,'EQUIPMENT_ENCRYPTION_KEY'))throw Error('UNEXPECTED_KEY_SYNTAX');
 return destination.replace(/\n*$/,'\n')+'EQUIPMENT_ENCRYPTION_KEY='+key+'\n';
}
function main(){
 if(process.getuid()!==0||process.argv.length!==3||!['CHECK','CONFIGURE'].includes(process.argv[2]))throw Error('INVALID_INVOCATION');
 const source='/opt/mikrotik-manager/api/.env';
 const destination='/etc/mikrotik-manager/primary/services/renewal-verifier.env';
 const dir=path.dirname(destination);
 for(let d=dir;;d=path.dirname(d)){
  const s=fs.lstatSync(d);
  if(!s.isDirectory()||s.uid!==0||(s.mode&0o022)!==0)throw Error('UNSAFE_DESTINATION_DIRECTORY');
  if(d==='/')break;
 }
 const existing=readProtected(destination,0);
 const updated=configure(readProtected(source),existing);
 if(updated===null){console.log('MKM_VERIFIER_KEY_CONFIG_OK');return;}
 if(process.argv[2]==='CHECK')throw Error('VERIFIER_KEY_NOT_CONFIGURED');
 const tmp=path.join(dir,'.verifier-'+crypto.randomBytes(16).toString('hex'));
 try{
  fs.writeFileSync(tmp,updated,{flag:'wx',mode:0o600});
  const fd=fs.openSync(tmp,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  if(readProtected(destination,0)!==existing)throw Error('CONFIG_CHANGED');
  fs.renameSync(tmp,destination);
  const d=fs.openSync(dir,'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}
 }finally{fs.rmSync(tmp,{force:true});}
 console.log('MKM_VERIFIER_KEY_CONFIG_OK');
}
if(require.main===module){
 try{main();}catch{console.error('MKM_VERIFIER_CONFIGURATION_FAILED');process.exitCode=1;}
}
module.exports={configure};
