const {validateId,hashToken}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');
const {deploymentProfile}=require('../../config/deploymentProfile');
function enrollmentScript({id,host,password,sshHumanPassword=false,profile='lab'}){
 const {source}=deploymentProfile(profile);
 validateId(id);address(host,profile);hashToken(password);
 const tag='mkm-maintenance-'+id, file=tag+'.pub';
 return {preflight:[
  '    :local mkMaintTag "'+tag+'";',
  '    :local mkMaintFile "'+file+'";',
  '    :if ([/ip service get ssh disabled] = false) do={ :error "MKM: SSH existente; revisar localmente" };',
  '    :if ([/ip ssh get host-key-type] != "rsa") do={ :error "MKM: chave SSH do servidor exige revisao" };',
  '    :if ([:len [/user find where name="mkm-maintenance"]] != 0) do={ :error "MKM: usuario de manutencao existente" };',
  '    :if ([:len [/user group find where name="mkm-maintenance"]] != 0) do={ :error "MKM: grupo de manutencao existente" };',
  '    :if ([:len [/file find where name=$mkMaintFile]] != 0) do={ :error "MKM: arquivo SSH existente" };',
  '    :if ([:len [/ip firewall filter find where comment~"^mkm-maintenance-"]] != 0) do={ :error "MKM: firewall de manutencao existente" };',
 ],install:[
  '        :set mkStage "SSH_KEY";',
  '        :local mkSshPub "";',
  '        :local mkMaintBody [:serialize to=json options=json.no-string-conversion value={"id"=$mkId;"proofToken"=$mkProof}];',
  '        :for mkN from=1 to=30 do={',
  '            :if ([:len $mkSshPub] = 0) do={',
  '                :local mkMaintResponse [/tool fetch url="http://'+source+':8787/maintenance-key" src-address=$mkHost http-method=post http-header-field="Content-Type:application/json" http-data=$mkMaintBody http-max-redirect-count=0 idle-timeout=5s output=user as-value];',
  '                :local mkMaintReply [:deserialize from=json value=($mkMaintResponse->"data")];',
  '                :if (($mkMaintReply->"status") = "key_ready") do={ :set mkSshPub ($mkMaintReply->"publicKey"); } else={',
  '                    :if (($mkMaintReply->"status") != "pending") do={ :error "MKM: resposta SSH invalida" }; :delay 5s;',
  '                };',
  '            };',
  '        };',
  '        :if (([:len $mkSshPub] != 80) || ([:pick $mkSshPub 0 12] != "ssh-ed25519 ")) do={ :error "MKM: chave SSH indisponivel" };',
  '        :set mkStage "SSH_SETUP";',
  '        :if (([/ip service get ssh disabled] = false) || ([:len [/user find where name="mkm-maintenance"]] != 0) || ([:len [/user group find where name="mkm-maintenance"]] != 0) || ([:len [/file find where name=$mkMaintFile]] != 0)) do={ :error "MKM: configuracao SSH alterada" };',
  '        :local mkMaintGroup false; :local mkMaintUser false; :local mkMaintFileMade false; :local mkMaintRules false; :local mkMaintSsh false;',
  '        :do {',
  '            /user group add name=mkm-maintenance policy=read,ssh,write,ftp,!local,!telnet,!reboot,!policy,!test,!winbox,!password,!web,!sniff,!sensitive,!api,!romon,!rest-api;',
  '            :set mkMaintGroup true;',
  '            /user add name=mkm-maintenance group=mkm-maintenance password="'+password+'" address='+source+'/32 comment=$mkMaintTag;',
  '            :set mkMaintUser true;',
  '            /file add name=$mkMaintFile type=file contents=$mkSshPub;',
  '            :set mkMaintFileMade true;',
  '            /user ssh-keys import public-key-file=$mkMaintFile user=mkm-maintenance;',
  '            /file remove [find where name=$mkMaintFile]; :set mkMaintFileMade false;',
  '            :set mkMaintRules true;',
  '            /ip firewall filter add chain=input action=drop protocol=tcp dst-port=22 comment=$mkMaintTag place-before=[:pick [/ip firewall filter find] 0];',
  '            /ip firewall filter add chain=input action=accept in-interface=$mkIface src-address='+source+'/32 dst-address="'+host+'/32" protocol=tcp dst-port=22 comment=$mkMaintTag place-before=[:pick [/ip firewall filter find] 0];',
  // Check successful import before allowing a policy that permits passwords
  // for users without a key. The maintenance password is random and is not
  // returned to the operator or persisted by this enrollment generator.
  '            :if ([:len [/user ssh-keys find where user="mkm-maintenance"]] != 1) do={ :error "MKM: chave de manutencao ausente ou ambigua" };',
  '            /ip ssh set strong-crypto=yes forwarding-enabled=no password-authentication='+(sshHumanPassword===true?'yes-if-no-key':'no')+';',
  '            :set mkMaintSsh true;',
  '            /ip service set ssh address='+source+'/32 port=22 disabled=no;',
  '        } on-error={',
  '            :if ($mkMaintSsh) do={ /ip service disable ssh; };',
  '            :if ($mkMaintRules) do={ /ip firewall filter remove [find where comment=$mkMaintTag]; };',
  '            :if ($mkMaintFileMade) do={ /file remove [find where name=$mkMaintFile]; };',
  '            :if ($mkMaintUser) do={ /user ssh-keys remove [find where user="mkm-maintenance"]; /user remove [find where name="mkm-maintenance" and comment=$mkMaintTag]; };',
  '            :if ($mkMaintGroup) do={ /user group remove [find where name="mkm-maintenance"]; };',
  '            :error "MKM: instalacao SSH incompleta";',
  '        };',
 ]};
}
module.exports={enrollmentScript};
