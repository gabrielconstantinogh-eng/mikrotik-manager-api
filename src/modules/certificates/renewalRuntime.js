const fs=require('node:fs');
const {deploymentProfile}=require('../../config/deploymentProfile');
function assertRenewalNamespace(stat=fs.statSync,profile='lab'){
    const current=stat('/proc/self/ns/net'),expected=stat(deploymentProfile(profile).renewalNamespaceHandle);
    if(current.dev!==expected.dev||current.ino!==expected.ino)
        throw Object.assign(Error('Namespace incorreto.'),{code:'INVALID_NAMESPACE'});
}
module.exports={assertRenewalNamespace};
