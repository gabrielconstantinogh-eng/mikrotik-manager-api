'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
// Linux systemd may use a root-owned 0440 file with a named-user ACL.
// Group bits then represent the ACL mask, not permission for the group.
// Inspect the SAME already-open fd (no pathname race), never its content.
// Any missing helper, unexpected ACL or metadata fails closed.
const ACL_CHECK=String.raw`
import os, struct, stat, sys
try:
    uid=os.getuid()
    s=os.fstat(3)
    if uid==0 or s.st_uid!=0 or s.st_gid!=0 or not stat.S_ISREG(s.st_mode) or stat.S_IMODE(s.st_mode)!=0o440:
        sys.exit(1)
    acl=os.getxattr(3,"system.posix_acl_access")
    if len(acl)!=44 or struct.unpack_from("<I",acl)[0]!=2:
        sys.exit(1)
    entries=list(struct.iter_unpack("<HHI",acl[4:]))
    sentinel=4294967295
    expected=[(1,4,sentinel),(2,4,uid),(4,0,sentinel),(16,4,sentinel),(32,0,sentinel)]
    sys.exit(0 if entries==expected else 1)
except Exception:
    sys.exit(1)
`; // 4-byte header + five 8-byte entries
function privateCredentialFile({fd,stat,directory}){
 if(!stat.isFile()||stat.size<1||stat.size>4096)return false;
 // Ordinary private fixtures/root preflight retain the old restriction.
 if((stat.mode&0o077)===0)return true;
 if(process.platform!=='linux'||typeof process.getuid!=='function'||process.getuid()===0||
    stat.uid!==0||stat.gid!==0||(stat.mode&0o7777)!==0o440)return false;
 // ACL exception only for systemd's fixed credential namespace and the
 // exact directory supplied to this process; never ordinary input files.
 if(typeof directory!=='string'||directory!==process.env.CREDENTIALS_DIRECTORY||
    !/^\/run\/credentials\/[A-Za-z0-9_.@:-]+\.service$/.test(directory))return false;
 try{
  if(path.resolve(directory)!==directory||fs.realpathSync(directory)!==directory)return false;
  const d=fs.lstatSync(directory);
  if(!d.isDirectory()||d.uid!==0||(d.mode&0o022)!==0)return false;
  execFileSync('/usr/bin/python3',['-I','-c',ACL_CHECK],{
   stdio:['ignore','ignore','ignore',fd],env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},timeout:3000
  });
  return true;
 }catch{return false;}
}
module.exports={privateCredentialFile};
