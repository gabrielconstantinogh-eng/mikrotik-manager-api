'use strict';

const {validateId,validatePublicKey}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');

function tag(id) { return 'mkm-gateway-winbox-'+validateId(id); }

function winboxServicePreflight() {
    return [
        '    :if (([/ip service get winbox disabled] = true) || ([/ip service get winbox port] != 8291)) do={ :error "MKM: servico WinBox desabilitado ou porta diferente; revisar localmente" };'
    ];
}

function newWinboxPreflight() {
    return [
        ...winboxServicePreflight(),
        '    :if ([:len [/ip firewall filter find where comment~"^mkm-gateway-winbox-"]] != 0) do={ :error "MKM: firewall WinBox gerenciado existente; nao sobrescrever" };'
    ];
}

// Same prepend-to-first-item pattern used by the homologated REST/SSH
// provisioning generators. The bootstrap filter already exists at this point.
const {deploymentProfile}=require('../../config/deploymentProfile');

function addWinboxRule(id,host,profile='lab') {
    const {source}=deploymentProfile(profile);
    address(host,profile);
    return '    /ip firewall filter add chain=input action=accept in-interface=wg-mkm src-address='+source+'/32 dst-address="'+host+'/32" protocol=tcp dst-port=8291 comment="'+tag(id)+'" place-before=[:pick [/ip firewall filter find] 0];';
}

function winboxRuleGuard(hostExpr) {
    // hostExpr is a code constant from this module, never external input.
    // RouterOS may render /32 values as either a host or a host/prefix.
    return [
        '    :local mkGwSrc [:tostr [/ip firewall filter get $mkGwRule src-address]];',
        '    :local mkGwDst [:tostr [/ip firewall filter get $mkGwRule dst-address]];',
        '    :local mkGwHost '+hostExpr+';',
        '    :if (([/ip firewall filter get $mkGwRule chain] != "input") || ([/ip firewall filter get $mkGwRule action] != "accept") || ([:tostr [/ip firewall filter get $mkGwRule in-interface]] != "wg-mkm")) do={ :error "MKM: regra WinBox divergente; revisar localmente" };',
        '    :if (([:tostr [/ip firewall filter get $mkGwRule protocol]] != "tcp") || ([:tostr [/ip firewall filter get $mkGwRule dst-port]] != "8291")) do={ :error "MKM: protocolo WinBox divergente; revisar localmente" };',
        '    :if (($mkGwSrc != "10.10.0.1") && ($mkGwSrc != "10.10.0.1/32")) do={ :error "MKM: origem WinBox divergente; revisar localmente" };',
        '    :if (($mkGwDst != $mkGwHost) && ($mkGwDst != ($mkGwHost . "/32"))) do={ :error "MKM: destino WinBox divergente; revisar localmente" };'
    ];
}

// Assisted upgrade for an already provisioned router. Identity is bound to
// the reservation and its own WG public key. No passwords/private keys.
function generateWinboxUpdateScript(target) {
    const id=validateId(target?.id),host=address(target?.host),pub=validatePublicKey(target?.public_key);
    const bootstrap='mkm-bootstrap-'+id,gw=tag(id);
    const lines=[
        '# MKM WinBox firewall update reservation '+id+'; LOCAL ADMIN ONLY.',
        '# No service/user change; backup first. Refuse mismatched identity.',
        '{',
        '    :local mkGwTag "'+gw+'";',
        '    :local mkBootTag "'+bootstrap+'";',
        '    :local mkWg [/interface wireguard find where name="wg-mkm"];',
        '    :if ([:len $mkWg] != 1) do={ :error "MKM: interface ausente ou ambigua" };',
        '    :if (([/interface wireguard get $mkWg comment] != $mkBootTag) || ([/interface wireguard get $mkWg public-key] != "'+pub+'")) do={ :error "MKM: reserva diferente; nenhuma alteracao" };',
        '    :if ([/interface wireguard get $mkWg disabled] = true) do={ :error "MKM: interface desabilitada; revisar localmente" };',
        '    :local mkAddr [/ip address find where interface="wg-mkm"];',
        '    :if ([:len $mkAddr] != 1) do={ :error "MKM: endereco ausente ou ambiguo" };',
        '    :if (([/ip address get $mkAddr comment] != $mkBootTag) || ([:tostr [/ip address get $mkAddr address]] != "'+host+'/32")) do={ :error "MKM: endereco divergente; nenhuma alteracao" };',
        ...winboxServicePreflight(),
        '    :local mkGwRules [/ip firewall filter find where comment=$mkGwTag];',
        '    :if ([:len $mkGwRules] > 1) do={ :error "MKM: regras WinBox duplicadas; revisar localmente" };',
        '    :local mkGwRule "";',
        '    :if ([:len $mkGwRules] = 1) do={ :set mkGwRule [:pick $mkGwRules 0];',
        ...winboxRuleGuard('"'+host+'"'),
        '        :if (([/ip firewall filter get $mkGwRule disabled] = true) || ([/ip firewall filter get $mkGwRule dynamic] = true)) do={ :error "MKM: regra WinBox inativa ou dinamica; revisar" };',
        '    };',
        '    :local mkDropCount 0; :local mkSeen false; :local mkBefore false;',
        '    :foreach mkF in=[/ip firewall filter find] do={',
        '        :if (([:len $mkGwRules] = 1) && ($mkF = $mkGwRule)) do={ :set mkSeen true; };',
        '        :if (([/ip firewall filter get $mkF comment] = $mkBootTag) && ([/ip firewall filter get $mkF chain] = "input") && ([/ip firewall filter get $mkF action] = "drop") && ([:tostr [/ip firewall filter get $mkF in-interface]] = "wg-mkm")) do={',
        '            :if (([/ip firewall filter get $mkF disabled] = true) || ([/ip firewall filter get $mkF dynamic] = true)) do={ :error "MKM: bloqueio WireGuard inativo; revisar" };',
        '            :set mkDropCount ($mkDropCount + 1); :if ($mkSeen) do={ :set mkBefore true; };',
        '        };',
        '    };',
        '    :if ($mkDropCount != 1) do={ :error "MKM: bloqueio WireGuard ausente ou ambiguo; revisar" };',
        '    :if ([:len $mkGwRules] = 1) do={',
        '        :if (!$mkBefore) do={ :error "MKM: regra WinBox fora de ordem; revisar" };',
        '        :put "MKM: regra WinBox existente; nenhuma alteracao.";',
        '    } else={',
        addWinboxRule(id,host),
        '        :put "MKM: regra WinBox criada.";',
        '    };',
        '}'
    ];
    return lines.join('\n')+'\n';
}

module.exports={tag,newWinboxPreflight,addWinboxRule,winboxRuleGuard,generateWinboxUpdateScript};
