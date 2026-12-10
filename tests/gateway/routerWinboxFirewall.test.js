'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const {bootstrapConfig,generateRouterScript}=require('../../src/modules/bootstrap/routerScript');
const {cleanupScript}=require('../../src/modules/provisioning/decommissionCleanup');
const {issueToken}=require('../../src/modules/provisioning/provisioningValidation');
const {addWinboxRule,generateWinboxUpdateScript}=require('../../src/modules/gateway/routerWinboxFirewall');

const key=Buffer.alloc(32,1).toString('base64');
const target={id:'4',host:'10.10.0.4',public_key:key};
const flags=['PROVISIONING_ENABLED','MKM_ADMIN_GATEWAY_ENABLED','MKM_GATEWAY_STREAM_ENABLED','MKM_BOOTSTRAP_DELIVERY_ENABLED','MKM_GATEWAY_WINBOX_PROVISIONING_ENABLED'];
const env={MKM_BOOTSTRAP_HTTPS_ORIGIN:'https://example.org',MKM_BOOTSTRAP_HUB_ENDPOINT:'192.0.2.20',MKM_BOOTSTRAP_HUB_PUBLIC_KEY:key,...Object.fromEntries(flags.map(f=>[f,'1']))};
function provision(config){
    return generateRouterScript({id:'4',address:target.host,activation_token:issueToken().token},config,issueToken().token,issueToken().token);
}
const rule=addWinboxRule('4',target.host);

test('WinBox firewall provisioning is off unless all explicit gateway and delivery flags are enabled',()=>{
    const c=bootstrapConfig(env);
    assert.equal(c.winbox,true);
    for(const flag of flags){
        const disabled=bootstrapConfig({...env,[flag]:'0'});
        assert.equal(disabled.winbox,false,flag);
        assert.ok(!provision(disabled).includes('mkm-gateway-winbox-4'),flag);
    }
    assert.ok(!provision({...c,delivery:false}).includes('mkm-gateway-winbox-4'));
    assert.ok(!provision({...c,winbox:'1'}).includes('mkm-gateway-winbox-4'));
});

test('provisioning installs one narrow rule before REST report and prepends before default drops',()=>{
    const s=provision(bootstrapConfig(env));
    assert.equal(s.split(rule).length,2);
    assert.match(rule,/chain=input action=accept in-interface=wg-mkm src-address=10\.10\.0\.1\/32 dst-address="10\.10\.0\.4\/32" protocol=tcp dst-port=8291 comment="mkm-gateway-winbox-4" place-before=\[:pick \[\/ip firewall filter find\] 0\]/);
    const pos=s.indexOf(rule);
    assert.ok(s.indexOf('firewall WinBox gerenciado existente')<s.indexOf('/interface wireguard add'));
    assert.ok(s.indexOf(':set mkStage "WINBOX_SETUP"')<pos);
    assert.ok(s.indexOf(':set mkStage "REST_REPORT"')>pos);
    assert.ok(s.indexOf('/interface wireguard disable',pos)>pos);
    assert.ok(!s.includes('/ip service set winbox'));
    assert.ok(!s.includes('/ip service enable winbox'));
});

test('assisted update checks router key, address, rule uniqueness and order before adding',()=>{
    const s=generateWinboxUpdateScript(target);
    const pos=s.indexOf(rule);
    for(const part of [key,'mkm-bootstrap-4','10.10.0.4/32','reserva diferente',
        'endereco divergente','regras WinBox duplicadas','origem WinBox divergente',
        'destino WinBox divergente','bloqueio WireGuard ausente ou ambiguo',
        'regra WinBox fora de ordem','nenhuma alteracao.']){
        assert.ok(s.indexOf(part)>=0&&s.indexOf(part)<pos,part);
    }
    assert.equal(s.split(rule).length,2);
    assert.ok(!s.includes('/ip firewall filter remove'));
    assert.ok(!s.includes('/ip firewall filter move'));
    assert.ok(!s.includes('/ip service set'));
    assert.ok(!s.includes('/user add'));
    assert.ok(!s.includes('/tool fetch'));
});

test('generator rejects noncanonical IDs, foreign pool addresses and unsafe public keys',()=>{
    for(const bad of [{id:'04'},{id:'4"; /system reset-configuration'},{host:'10.10.0.1'},
        {host:'10.10.0.4/32'},{host:'192.168.1.1'},{public_key:'bad'},
        {public_key:Buffer.alloc(32).toString('base64')}]){
        assert.throws(()=>generateWinboxUpdateScript({...target,...bad}));
    }
});

test('cleanup allows only matching reservation tag and validates rule before disabling interface',()=>{
    const s=cleanupScript({id:'4',public_key:key,fingerprints:[]});
    assert.ok(s.includes(':local mkGwTag "mkm-gateway-winbox-4"'));
    assert.ok(s.includes('($c != $mkGwTag)'));
    const stop=s.indexOf('/interface wireguard disable');
    assert.ok(s.indexOf('reserva diferente')<stop);
    assert.ok(s.indexOf('regras WinBox duplicadas')<stop);
    assert.ok(s.indexOf('destino WinBox divergente')<stop);
    assert.ok(s.indexOf('/ip firewall filter remove $mkGwRules')>stop);
    assert.ok(s.indexOf('/ip firewall filter remove $mkGwRules')<s.indexOf('/interface wireguard remove'));
    assert.ok(!s.includes('/ip service disable winbox'));
    assert.ok(!s.includes('/ip firewall filter remove [find where comment~"^mkm-gateway'));
});

test('offline exporter accepts only explicit public reservation identity and emits safe error',()=>{
    const cmd=path.resolve(__dirname,'../../scripts/export-winbox-firewall-update.js');
    const run=input=>spawnSync(process.execPath,[cmd],{input,encoding:'utf8',timeout:5000});
    const good=run(JSON.stringify(target));
    assert.equal(good.status,0,good.stderr);
    assert.equal(good.stdout,generateWinboxUpdateScript(target));
    for(const bad of ['bad json',JSON.stringify({...target,password:'never-print-me'}),JSON.stringify({...target,host:'0.0.0.0'})]){
        const out=run(bad);
        assert.equal(out.status,1);
        assert.equal(out.stdout,'');
        assert.equal(out.stderr,'MKM: alvo de atualizacao WinBox invalido\n');
    }
});
