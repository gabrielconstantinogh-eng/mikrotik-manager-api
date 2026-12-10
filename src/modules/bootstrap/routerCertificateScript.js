const {hashToken,validateId,issueToken}=require('../provisioning/provisioningValidation');
const {enrollmentScript}=require('../maintenance/routerEnrollmentScript');
const {address}=require('../wireguard/wireguardAdapter');
const {newWinboxPreflight,addWinboxRule}=require('../gateway/routerWinboxFirewall');

const {deploymentProfile}=require('../../config/deploymentProfile');
function deliveryScript({id,host,password,keyPassphrase,enrollment=false,winbox=false,sshHumanPassword=false,profile='lab'}){
    const {source}=deploymentProfile(profile);
    validateId(id);address(host,profile);hashToken(password);hashToken(keyPassphrase);
    if(password===keyPassphrase)throw Error('INVALID_KEY_PASSPHRASE');
    const name='mkm-rest-'+id,file=name+'.crt',template=name+'-request';
    const maintenance=enrollment?enrollmentScript({id,host,profile,password:issueToken().token,sshHumanPassword:sshHumanPassword===true}):null;
    return {
        preflight:[
            ...(maintenance?maintenance.preflight:[]),
            ...(winbox===true?newWinboxPreflight():[]),
            '    :local mkCert "'+name+'";',
            '    :local mkCertFile "'+file+'";',
            '    :local mkTemplate "'+template+'";',
            '    :local mkPassword "'+password+'";',
            '    :local mkKeyPass "'+keyPassphrase+'";',
            '    :if (([/ip service get www disabled] = false) || ([/ip service get www-ssl disabled] = false)) do={ :error "MKM: servico web existente; revisao manual" };',
            '    :local mkOldCert [/ip service get www-ssl certificate];',
            '    :if (([:len $mkOldCert] != 0) && ($mkOldCert != "none")) do={ :error "MKM: certificado web preexistente" };',
            '    :if ([:len [/ip service find where port=8443 and disabled=no]] != 0) do={ :error "MKM: porta 8443 em uso" };',
            '    :if ([:len [/user find where name="mkm-monitor"]] != 0) do={ :error "MKM: usuario existente" };',
            '    :if ([:len [/user group find where name="mkm-monitor"]] != 0) do={ :error "MKM: grupo existente" };',
            '    :if ([:len [/certificate find where name=$mkCert or name=$mkTemplate]] != 0) do={ :error "MKM: certificado existente" };',
            '    :if ([:len [/file find where name="certificate-request.pem" or name="certificate-request_key.pem" or name=$mkCertFile]] != 0) do={ :error "MKM: arquivo de certificado existente" };'
        ],
        install:[
            '    # The encrypted key file never leaves this router.',
            '    :local mkStage "TLS_CSR";',
            '    :local mkWebChanged false; :local mkUserCreated false;',
            '    :do {',
            '        /certificate add name=$mkTemplate common-name="'+host+'" subject-alt-name=IP:'+host+' key-size=2048 key-usage=digital-signature,key-encipherment,tls-server;',
            '        /certificate create-certificate-request template=$mkTemplate key-passphrase=$mkKeyPass;',
            '        :local mkCsr [/file get [find where name="certificate-request.pem"] contents];',
            '        :local mkCsrBody [:serialize to=json options=json.no-string-conversion value={"id"=$mkId;"proofToken"=$mkProof;"csr"=$mkCsr}];',
            '        :set mkStage "TLS_ISSUE";',
            '        :local mkLeaf ""; :local mkFingerprint "";',
            '        :for mkWait from=1 to=30 do={',
            '            :if ([:len $mkLeaf] = 0) do={',
            '                :local mkResponse [/tool fetch url="http://'+source+':8787/certificate" src-address=$mkHost http-method=post http-header-field="Content-Type:application/json" http-data=$mkCsrBody http-max-redirect-count=0 idle-timeout=5s output=user as-value];',
            '                :local mkCertReply [:deserialize from=json value=($mkResponse->"data")];',
            '                :if (($mkCertReply->"status") = "certificate_ready") do={ :set mkLeaf ($mkCertReply->"certificate"); :set mkFingerprint ($mkCertReply->"fingerprint"); } else={',
            '                    :if (($mkCertReply->"status") != "pending") do={ :error "MKM: resposta de certificado invalida" };',
            '                    :delay 5s;',
            '                };',
            '            };',
            '        };',
            '        :if (([:len $mkLeaf] = 0) || ([:len $mkFingerprint] != 64)) do={ :error "MKM: certificado indisponivel" };',
            '        :set mkStage "TLS_IMPORT";',
            '        /file add name=$mkCertFile type=file contents=$mkLeaf;',
            '        /certificate import file-name=$mkCertFile name=$mkCert trusted=no;',
            '        /certificate import file-name=certificate-request_key.pem passphrase=$mkKeyPass;',
            '        :local mkImported [/certificate find where fingerprint=$mkFingerprint and private-key=yes];',
            '        :if ([:len $mkImported] != 1) do={ :error "MKM: certificado sem chave local ou fingerprint incorreto" };',
            '        :if ([/certificate get $mkImported name] != $mkCert) do={ :error "MKM: nome inesperado do certificado" };',
            '        /file remove [find where name=$mkCertFile];',
            '        /file remove [find where name="certificate-request.pem"];',
            '        /file remove [find where name="certificate-request_key.pem"];',
            '        :if ([:len [/certificate find where name=$mkTemplate]] = 1) do={ /certificate remove [find where name=$mkTemplate]; };',
            '        :set mkStage "REST_SETUP";',
            '        # Refuse a concurrent web service change; do not overwrite active services.',
            '        :if (([/ip service get www disabled] = false) || ([/ip service get www-ssl disabled] = false) || ([:len [/ip service find where port=8443 and disabled=no]] != 0)) do={ :error "MKM: servico web alterado" };',
            '        /user group add name=mkm-monitor policy=read,test,api,rest-api,!local,!telnet,!ssh,!ftp,!reboot,!write,!policy,!winbox,!password,!web,!sniff,!sensitive,!romon;',
            '        /user add name=mkm-monitor group=mkm-monitor password=$mkPassword address='+source+'/32 comment=$mkTag;',
            '        :set mkUserCreated true;',
            '        /ip firewall filter add chain=input action=accept in-interface=$mkIface src-address='+source+'/32 dst-address="'+host+'/32" protocol=tcp dst-port=8443 comment=$mkTag place-before=[:pick [/ip firewall filter find] 0];',
            '        /ip firewall filter add chain=input action=accept in-interface=$mkIface src-address='+source+'/32 dst-address="'+host+'/32" protocol=icmp comment=$mkTag place-before=[:pick [/ip firewall filter find] 0];',
            '        /ip firewall filter add chain=input action=drop in-interface=!wg-mkm protocol=tcp dst-port=8443 comment=$mkTag place-before=[:pick [/ip firewall filter find] 0];',
            '        /ip service set www-ssl certificate=$mkCert address='+source+'/32 port=8443 tls-version=only-1.2 disabled=no;',
            '        :set mkWebChanged true;',
            ...(maintenance?maintenance.install:[]),
            ...(winbox===true?['        :set mkStage "WINBOX_SETUP";',...newWinboxPreflight(),addWinboxRule(id,host,profile)]:[]),
            '        :set mkStage "REST_REPORT";',
            '        :local mkReportBody [:serialize to=json options=json.no-string-conversion value={"id"=$mkId;"proofToken"=$mkProof;"fingerprint"=$mkFingerprint}];',
            '        :local mkReport [/tool fetch url="http://'+source+':8787/rest-report" src-address=$mkHost http-method=post http-header-field="Content-Type:application/json" http-data=$mkReportBody http-max-redirect-count=0 idle-timeout=5s output=user as-value];',
            '        :local mkReportReply [:deserialize from=json value=($mkReport->"data")];',
            '        :if (($mkReportReply->"status") != "rest_reported") do={ :error "MKM: confirmacao recusada" };',
            '    } on-error={',
            ...(maintenance?['        :if ([:len [/user find where name=\"mkm-maintenance\" and comment=$mkMaintTag]] = 1) do={ /ip service disable ssh; };']:[]),
            '        :if ($mkWebChanged && ([/ip service get www-ssl certificate] = $mkCert)) do={ /ip service disable www-ssl; };',
            '        :if ($mkUserCreated) do={ /user disable [find where name="mkm-monitor" and comment=$mkTag]; };',
            '        /interface wireguard disable [find where name=$mkIface];',
            '        :error ("MKM: falha na etapa " . $mkStage . "; revisar objetos MKM localmente e abortar reserva");',
            '    };',
            '    :put "MKM: REST informado. Aguardando verificacao independente e ativacao." ;'
        ]
    };
}
module.exports={deliveryScript};
