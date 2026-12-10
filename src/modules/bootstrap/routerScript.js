const {deliveryScript}=require('./routerCertificateScript');
const {isIPv4}=require('node:net');
const {validateId,validatePublicKey,hashToken,issueToken}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');

const {deploymentProfile}=require('../../config/deploymentProfile');
function bootstrapConfig(env){
    const profile=deploymentProfile(env.MKM_DEPLOYMENT_PROFILE ?? 'lab');
    const origin=env.MKM_BOOTSTRAP_HTTPS_ORIGIN;
    if(typeof origin!=='string'||!/^https:\/\/[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(origin))throw Error('INVALID_BOOTSTRAP_ORIGIN');
    const url=new URL(origin);
    if(url.origin!==origin.toLowerCase()||url.hostname==='localhost'||url.hostname.endsWith('.local'))throw Error('INVALID_BOOTSTRAP_ORIGIN');
    const endpoint=env.MKM_BOOTSTRAP_HUB_ENDPOINT;
    if(!isIPv4(endpoint)||(endpoint.startsWith('10.10.0.')||endpoint.startsWith('10.11.0.'))||endpoint.startsWith('127.')||endpoint==='0.0.0.0')throw Error('INVALID_BOOTSTRAP_ENDPOINT');
    const hubPublicKey=validatePublicKey(env.MKM_BOOTSTRAP_HUB_PUBLIC_KEY);
    return {profile:profile.name,origin,endpoint,hubPublicKey,delivery:env.MKM_BOOTSTRAP_DELIVERY_ENABLED==='1',enrollment:env.MKM_ENROLLMENT_ENABLED==='1',sshHumanPassword:env.PROVISIONING_ENABLED==='1' && env.MKM_ADMIN_GATEWAY_ENABLED==='1' && env.MKM_GATEWAY_STREAM_ENABLED==='1' && env.MKM_BOOTSTRAP_DELIVERY_ENABLED==='1' && env.MKM_ENROLLMENT_ENABLED==='1' && env.MKM_GATEWAY_SSH_PASSWORD_PROVISIONING_ENABLED==='1',winbox:env.PROVISIONING_ENABLED==='1' && env.MKM_ADMIN_GATEWAY_ENABLED==='1' && env.MKM_GATEWAY_STREAM_ENABLED==='1' && env.MKM_BOOTSTRAP_DELIVERY_ENABLED==='1' && env.MKM_GATEWAY_WINBOX_PROVISIONING_ENABLED==='1'};
}
function generateRouterScript(reservation,config,proofToken=issueToken().token,monitorPassword){
    const {id,activation_token:token}=reservation;
    const profile=deploymentProfile(config.profile ?? 'lab');
    const {source,prefix,udpPort}=profile;
    const subnet=prefix+'0/24', addressPattern=prefix.replaceAll('.','[.]');
    validateId(id);address(reservation.address,profile.name);hashToken(token);hashToken(proofToken);
    if(token===proofToken)throw Error('INVALID_PROOF_TOKEN');
    // All interpolated fields are strictly constrained; never interpolate name/description.
    const {origin,endpoint,hubPublicKey}=bootstrapConfig({
        MKM_DEPLOYMENT_PROFILE:profile.name,MKM_BOOTSTRAP_HTTPS_ORIGIN:config.origin,MKM_BOOTSTRAP_HUB_ENDPOINT:config.endpoint,
        MKM_BOOTSTRAP_HUB_PUBLIC_KEY:config.hubPublicKey});
    const host=reservation.address,tag='mkm-bootstrap-'+id;
    const extra=config.delivery?deliveryScript({id,host,profile:profile.name,password:monitorPassword,keyPassphrase:issueToken().token,enrollment:config.enrollment===true,sshHumanPassword:config.sshHumanPassword===true,winbox:config.winbox===true}):null;
    const lines=[
        extra?'# MKM etapa 6B - tunel e REST, NAO ativacao completa':'# MKM etapa 6A - teste de tunel, NAO ativacao completa',
        '{',
        '    :local mkId "'+id+'";',
        '    :local mkToken "'+token+'";',
        '    :local mkProof "'+proofToken+'";',
        '    :local mkHost '+host+';',
        '    :local mkIface "wg-mkm";',
        '    :local mkTag "'+tag+'";',
        ...(extra?extra.preflight:[]),
        '    :if ([:len [/interface find where name=$mkIface]] != 0) do={ :error "MKM: interface existente; nao sobrescrever" };',
        '    :if ([:len [/ip firewall filter find where comment~"^mkm-bootstrap-"]] != 0) do={ :error "MKM: regras de bootstrap existentes" };',
        '    :if ([:len [/ip address find where address~"^'+addressPattern+'"]] != 0) do={ :error "MKM: endereco de gerenciamento existente" };',
        '    :foreach mkRoute in=[/ip route find] do={',
        '        :local mkDst [/ip route get $mkRoute dst-address];',
        '        :if ($mkDst != 0.0.0.0/0) do={',
        '            :if (('+subnet+' in $mkDst) || ($mkDst in '+subnet+')) do={ :error "MKM: conflito de rede '+subnet+'" };',
        '        };',
        '    };',
        '    :if ([:len [/routing rule find]] != 0) do={ :error "MKM: roteamento por politica exige revisao manual" };',
        '    :if ([:len [/ip firewall mangle find where action=mark-routing]] != 0) do={ :error "MKM: routing marks exigem revisao manual" };',
        '    /interface wireguard add name=$mkIface mtu=1420 disabled=yes comment=$mkTag;',
        '    :local mkPub [/interface wireguard get [find where name=$mkIface] public-key];',
        '    /ip address add address="'+host+'/32" interface=$mkIface comment=$mkTag;',
        '    /ip route add dst-address='+source+'/32 gateway=$mkIface comment=$mkTag;',
        '    /interface wireguard peers add interface=$mkIface public-key="'+hubPublicKey+'" endpoint-address='+endpoint+' endpoint-port='+udpPort+' allowed-address='+source+'/32 persistent-keepalive=25s comment=$mkTag;',
        '    # Install narrow input/forward rules BEFORE enabling the interface.',
        '    :local mkAddRule do={',
        '        :if ([:len [/ip firewall filter find]] = 0) do={',
        '            /ip firewall filter add chain=$1 action=drop in-interface=$2 comment=$3;',
        '        } else={ /ip firewall filter add chain=$1 action=drop in-interface=$2 comment=$3 place-before=[:pick [/ip firewall filter find] 0]; };',
        '    };',
        '    $mkAddRule "input" $mkIface $mkTag;',
        '    $mkAddRule "forward" $mkIface $mkTag;',
        '    /ip firewall filter add chain=forward action=drop out-interface=$mkIface comment=$mkTag place-before=[:pick [/ip firewall filter find] 0];',
        '    /ip firewall filter add chain=input action=accept in-interface=$mkIface src-address='+source+'/32 protocol=tcp src-port=8787 connection-state=established comment=$mkTag place-before=[:pick [/ip firewall filter find] 0];',
        '    /ip firewall filter add chain=output action=drop src-address="'+host+'/32" dst-address='+source+'/32 protocol=tcp dst-port=8787 out-interface=!wg-mkm comment=$mkTag place-before=[:pick [/ip firewall filter find] 0];',
        '    :local mkBody [:serialize to=json options=json.no-string-conversion value={"id"=$mkId;"token"=$mkToken;"proofToken"=$mkProof;"publicKey"=$mkPub}];',
        '    :local mkClaim [/tool fetch url="'+origin+'/provisioning/bootstrap/claim" http-method=post http-header-field="Content-Type:application/json" http-data=$mkBody check-certificate=yes http-max-redirect-count=0 idle-timeout=10s output=user as-value];',
        '    :local mkReply [:deserialize from=json value=($mkClaim->"data")];',
        '    :if ((($mkReply->"status") != "claimed") || (($mkReply->"address") != "'+host+'") || (($mkReply->"id") != $mkId)) do={ :error "MKM: resposta de ativacao invalida" };',
        '    /interface wireguard enable [find where name=$mkIface];',
        '    :local mkProven false;',
        '    :local mkProofBody [:serialize to=json options=json.no-string-conversion value={"id"=$mkId;"proofToken"=$mkProof}];',
        '    :for mkTry from=1 to=12 do={',
        '        :if (!$mkProven) do={',
        '            :do {',
        '                :local mkResult [/tool fetch url="http://'+source+':8787/proof" src-address=$mkHost http-method=post http-header-field="Content-Type:application/json" http-data=$mkProofBody http-max-redirect-count=0 idle-timeout=5s output=user as-value];',
        '                :local mkStatus [:deserialize from=json value=($mkResult->"data")];',
        '                :if (($mkStatus->"status") = "tunnel_proven") do={ :set mkProven true; };',
        '            } on-error={ :delay 5s; };',
        '            :if (!$mkProven) do={ :delay 5s; };',
        '        };',
        '    };',
        '    :if (!$mkProven) do={ /interface wireguard disable [find where name=$mkIface]; :error "MKM: prova nao concluida; solicitar cancelamento ao operador" };',
        ...(extra?extra.install:['    :put "MKM: tunel comprovado. Certificado, REST e ativacao ainda pendentes.";']),
        '}'
    ];
    return lines.join('\n')+'\n';
}
module.exports={bootstrapConfig,generateRouterScript};
