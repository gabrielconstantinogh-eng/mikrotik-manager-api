const fs=require('node:fs');
const REF='/run/mkm-renewal-netns';
function assertRenewalNamespace(stat=fs.statSync){
    const current=stat('/proc/self/ns/net'),expected=stat(REF);
    if(current.dev!==expected.dev||current.ino!==expected.ino)
        throw Object.assign(Error('Namespace incorreto.'),{code:'INVALID_NAMESPACE'});
}
module.exports={assertRenewalNamespace};
