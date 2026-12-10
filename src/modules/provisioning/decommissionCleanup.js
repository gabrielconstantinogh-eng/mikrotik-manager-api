const {id,key}=require('./lifecycleOperator');
const {tag:winboxTag,winboxRuleGuard}=require('../gateway/routerWinboxFirewall');
function cleanupScript(target){
 const rid=id(target.id),pub=key(target.public_key);
 if(!Array.isArray(target.fingerprints)||target.fingerprints.length>256||target.fingerprints.some(f=>typeof f!=='string'||! /^[a-f0-9]{64}$/.test(f)))throw Error('INVALID_FINGERPRINTS');
 const tag='mkm-bootstrap-'+rid,mtag='mkm-maintenance-'+rid;
 const lines=[
 '# MKM cleanup reservation '+rid+'; LOCAL ADMIN ACCESS ONLY; backup before import.',
 '# Removes only matching MKM objects. Does not reset the router or restore old web settings.',
 '{',
 '    :local mkIface "wg-mkm";',
 '    :local mkTag "'+tag+'";',
 '    :local mkMaintTag "'+mtag+'";',
 '    :local mkGwTag "'+winboxTag(rid)+'";',
 '    :local mkWg [/interface wireguard find where name=$mkIface];',
 '    :if ([:len $mkWg] != 1) do={ :error "MKM: interface ausente ou ambigua; revisar localmente" };',
 '    :if (([/interface wireguard get $mkWg comment] != $mkTag) || ([/interface wireguard get $mkWg public-key] != "'+pub+'")) do={ :error "MKM: reserva diferente; nenhuma alteracao" };',
 '    :if ([:len [/interface bridge port find where interface=$mkIface]] != 0) do={ :error "MKM: interface em bridge; revisar" };',
 '    :if ([:len [/interface list member find where interface=$mkIface]] != 0) do={ :error "MKM: interface em lista; revisar" };',
 '    :foreach p in=[/interface wireguard peers find where interface=$mkIface] do={ :if ([/interface wireguard peers get $p comment] != $mkTag) do={ :error "MKM: peer extra; revisar" }; };',
 '    :foreach a in=[/ip address find where interface=$mkIface] do={ :if ([/ip address get $a comment] != $mkTag) do={ :error "MKM: endereco extra; revisar" }; };',
 '    :foreach r in=[/ip route find where gateway=$mkIface and dynamic=no] do={ :if ([/ip route get $r comment] != $mkTag) do={ :error "MKM: rota extra; revisar" }; };',
 '    :foreach f in=[/ip firewall filter find where in-interface=$mkIface or out-interface=$mkIface] do={ :local c [/ip firewall filter get $f comment]; :if (($c != $mkTag) && ($c != $mkMaintTag) && ($c != $mkGwTag)) do={ :error "MKM: regra extra; revisar" }; };',
 '    :if ([:len [/user find where name="mkm-monitor" and comment!=$mkTag]] != 0) do={ :error "MKM: usuario monitor sem marca esperada" };',
 '    :if ([:len [/user find where name="mkm-maintenance" and comment!=$mkMaintTag]] != 0) do={ :error "MKM: manutencao sem marca; revisar usuario e regras manualmente" };',
 '    :local mkGwRules [/ip firewall filter find where comment=$mkGwTag];',
 '    :if ([:len $mkGwRules] > 1) do={ :error "MKM: regras WinBox duplicadas; revisar localmente" };',
 '    :if ([:len $mkGwRules] = 1) do={',
 '        :local mkGwRule [:pick $mkGwRules 0];',
 '        :local mkGwAddr [/ip address find where interface=$mkIface];',
 '        :if ([:len $mkGwAddr] != 1) do={ :error "MKM: endereco ambiguo para limpeza WinBox" };',
 '        :local mkGwCidr [:tostr [/ip address get $mkGwAddr address]];',
 '        :local mkGwSlash [:find $mkGwCidr "/"];',
 '        :if ([:pick $mkGwCidr $mkGwSlash [:len $mkGwCidr]] != "/32") do={ :error "MKM: prefixo WinBox divergente" };',
 ...winboxRuleGuard('[:pick $mkGwCidr 0 $mkGwSlash]'),
 '    };',
 // Preflight certificate ownership before modifications. Fingerprints are immutable.
 ...target.fingerprints.flatMap(fp=>[
 '    :foreach c in=[/certificate find where fingerprint="'+fp+'"] do={',
 '        :local cn [/certificate get $c name];',
 '        :foreach s in=[/ip service find where certificate=$cn] do={ :if ([/ip service get $s name] != "www-ssl") do={ :error "MKM: certificado em outro servico; revisar" }; };',
 '    };']),
 '    :if ([:len [/user find where name=\"mkm-maintenance\" and comment=$mkMaintTag]] = 1) do={',
 '        :if (([/ip service get ssh disabled] = false) && (([/ip service get ssh port] != 22) || ([:tostr [/ip service get ssh address]] != \"10.10.0.1/32\"))) do={ :error \"MKM: servico SSH alterado; revisar\" };',
 '    };',
 '    /interface wireguard disable $mkWg;',
 ...target.fingerprints.flatMap(fp=>[
 '    :foreach c in=[/certificate find where fingerprint="'+fp+'"] do={',
 '        :local cn [/certificate get $c name];',
 '        :if ([/ip service get www-ssl certificate] = $cn) do={ /ip service set www-ssl disabled=yes certificate=none; };',
 '        /certificate remove $c;',
 '    };']),
 '    :if ([:len [/user find where name="mkm-maintenance" and comment=$mkMaintTag]] = 1) do={',
 '        /ip service disable ssh;',
 '        /user ssh-keys remove [find where user="mkm-maintenance"];',
 '        /user remove [find where name="mkm-maintenance" and comment=$mkMaintTag];',
 '        :if ([:len [/user find where group="mkm-maintenance"]] = 0) do={ /user group remove [find where name="mkm-maintenance"]; };',
 '    };',
 '    :if ([:len [/user find where name="mkm-monitor" and comment=$mkTag]] = 1) do={',
 '        /user remove [find where name="mkm-monitor" and comment=$mkTag];',
 '        :if ([:len [/user find where group="mkm-monitor"]] = 0) do={ /user group remove [find where name="mkm-monitor"]; };',
 '    };',
 '    /ip firewall filter remove [find where comment=$mkTag];',
 '    /ip firewall filter remove [find where comment=$mkMaintTag];',
 '    :if ([:len $mkGwRules] = 1) do={ /ip firewall filter remove $mkGwRules; };',
 '    /ip route remove [find where comment=$mkTag];',
 '    /ip address remove [find where interface=$mkIface and comment=$mkTag];',
 '    /interface wireguard peers remove [find where interface=$mkIface and comment=$mkTag];',
 '    /interface wireguard remove $mkWg;',
 '    :put "MKM: limpeza concluida. Remova scripts .rsc antigos e revise objetos remanescentes localmente.";',
 '}' ];
 return lines.join('\n')+'\n';
}
module.exports={cleanupScript};
