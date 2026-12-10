'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {bootstrapConfig,generateRouterScript}=require('../../src/modules/bootstrap/routerScript');
const {issueToken}=require('../../src/modules/provisioning/provisioningValidation');
const {enrollmentScript}=require('../../src/modules/maintenance/routerEnrollmentScript');

const flags=['PROVISIONING_ENABLED','MKM_ADMIN_GATEWAY_ENABLED','MKM_GATEWAY_STREAM_ENABLED',
    'MKM_BOOTSTRAP_DELIVERY_ENABLED','MKM_ENROLLMENT_ENABLED','MKM_GATEWAY_SSH_PASSWORD_PROVISIONING_ENABLED'];
const env={MKM_BOOTSTRAP_HTTPS_ORIGIN:'https://example.org',
    MKM_BOOTSTRAP_HUB_ENDPOINT:'192.0.2.20',
    MKM_BOOTSTRAP_HUB_PUBLIC_KEY:Buffer.alloc(32,1).toString('base64'),
    ...Object.fromEntries(flags.map(f=>[f,'1']))};
function script(config){
    return generateRouterScript({id:'4',address:'10.10.0.4',activation_token:issueToken().token},
        config,issueToken().token,issueToken().token);
}

test('SSH password policy is opt-in and requires gateway, delivery and enrollment flags',()=>{
    const config=bootstrapConfig(env);
    assert.equal(config.sshHumanPassword,true);
    assert.match(script(config),/password-authentication=yes-if-no-key;/);
    for(const flag of flags){
        const disabled=bootstrapConfig({...env,[flag]:'0'});
        assert.equal(disabled.sshHumanPassword,false,flag);
        assert.ok(!script(disabled).includes('password-authentication=yes-if-no-key'),flag);
    }
    const withoutFlag={...env};
    delete withoutFlag.MKM_GATEWAY_SSH_PASSWORD_PROVISIONING_ENABLED;
    assert.equal(bootstrapConfig(withoutFlag).sshHumanPassword,false);
    assert.match(script(bootstrapConfig(withoutFlag)),/password-authentication=no;/);
    assert.ok(!script({...config,delivery:false}).includes('/ip ssh set'));
    assert.ok(!script({...config,enrollment:false}).includes('/ip ssh set'));
    assert.match(script({...config,sshHumanPassword:'1'}),/password-authentication=no;/);
});

test('maintenance key must exist before SSH policy and service are enabled',()=>{
    const s=script(bootstrapConfig(env));
    const positions=[
        '/user ssh-keys import public-key-file=$mkMaintFile user=mkm-maintenance',
        '/ip firewall filter add chain=input action=drop protocol=tcp dst-port=22',
        '/ip firewall filter add chain=input action=accept in-interface=$mkIface src-address=10.10.0.1/32 dst-address="10.10.0.4/32" protocol=tcp dst-port=22',
        '[:len [/user ssh-keys find where user="mkm-maintenance"]] != 1',
        '/ip ssh set strong-crypto=yes forwarding-enabled=no password-authentication=yes-if-no-key;',
        '/ip service set ssh address=10.10.0.1/32 port=22 disabled=no'
    ].map(x=>s.indexOf(x));
    assert.ok(positions.every((pos,i)=>pos>=0&&(i===0||pos>positions[i-1])));
    assert.ok(!/password-authentication=yes[;\s]/.test(s));
    assert.match(s,/\/ip service disable ssh/);
    assert.match(s,/\/interface wireguard disable/);
});

test('password support does not create human accounts or elevate technical groups',()=>{
    const base={id:'4',host:'10.10.0.4',password:issueToken().token};
    const before=enrollmentScript(base), after=enrollmentScript({...base,sshHumanPassword:true});
    assert.deepEqual(after.preflight,before.preflight);
    assert.deepEqual(after.install,before.install.map(l=>l.replace('password-authentication=no;','password-authentication=yes-if-no-key;')));
    const s=script(bootstrapConfig(env));
    const userLines=s.split('\n').filter(l=>/\/user add /.test(l));
    const groupLines=s.split('\n').filter(l=>/\/user group add /.test(l));
    assert.equal(userLines.length,2);
    assert.equal(groupLines.length,2);
    assert.ok(userLines.some(l=>l.includes('name=mkm-monitor')));
    assert.ok(userLines.some(l=>l.includes('name=mkm-maintenance')));
    assert.ok(groupLines.every(l=>l.includes('!policy')&&l.includes('!winbox')));
});
