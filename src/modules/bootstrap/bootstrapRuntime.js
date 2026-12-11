const fs = require('node:fs');
const {deploymentProfile}=require('../../config/deploymentProfile');

const SAFE_CODES = new Set([
    'INVALID_NAMESPACE', 'EACCES', 'EPERM', 'ENOENT', 'ENOTDIR',
    'EADDRINUSE', 'EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EMFILE', 'ENFILE'
]);

function assertBootstrapNamespace(stat = fs.statSync, profile='lab') {
    const current = stat('/proc/self/ns/net');
    const expected = stat(profile === 'primary' ? '/run/mkm-primary-bootstrap-netns' : '/run/netns/'+deploymentProfile(profile).namespace);
    if (current.dev !== expected.dev || current.ino !== expected.ino) {
        throw Object.assign(new Error('Namespace incorreto.'), { code: 'INVALID_NAMESPACE' });
    }
}

function startupErrorCode(error) {
    return SAFE_CODES.has(error?.code) ? error.code : 'UNKNOWN_ERROR';
}

module.exports = { assertBootstrapNamespace, startupErrorCode };
