const {validateId,hashToken,validatePublicKey}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');

const {deploymentProfile}=require('../../config/deploymentProfile');

// Experimental RSC for one explicitly authorized job. No persistent script source,
// no scheduler, no switch of www-ssl. Never log the returned RSC.
function generateRenewalStageScript({reservationId,renewalId,host,token,keyPassphrase,hubPublicKey,previousFingerprint,profile='lab'}) {
    validateId(reservationId);validateId(renewalId);address(host,profile);
    hashToken(token);hashToken(keyPassphrase);validatePublicKey(hubPublicKey);
    if(token===keyPassphrase||typeof previousFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(previousFingerprint))
        throw Error('INVALID_RENEWAL_STAGE_CONFIG');
    const {source}=deploymentProfile(profile);
    const tag=`mkm-renewal-${reservationId}`;
    const base=`${tag}-${renewalId}`;
    return `# MKM - EXPERIMENTAL: staging de um unico certificado, sem troca REST.
# Contem credenciais. Transferir por canal seguro; nao registrar nem versionar.
{
    :local mkId "${reservationId}";
    :local mkJob "${renewalId}";
    :local mkHost "${host}";
    :local mkToken "${token}";
    :local mkPass "${keyPassphrase}";
    :local mkPeerKey "${hubPublicKey}";
    :local mkOldFingerprint "${previousFingerprint}";
    :local mkName "${base}";
    :local mkTemplate "${base}-request";
    :local mkGuard "${tag}-egress";
    :local mkPrefix "";
    :if ([:len [/file find where name="flash" and type="directory"]] = 1) do={ :set mkPrefix "flash/"; };
    :local mkStateFile ($mkPrefix . $mkName . ".state");
    :local mkCsrFile ($mkPrefix . $mkName . ".csr");
    :local mkKeyFile ($mkPrefix . $mkName . ".key");
    :local mkLeafFile ($mkPrefix . $mkName . ".crt");
    :local mkState "";
    :local mkGuardIds [/ip firewall filter find where chain=output];
    :local mkGuardId [/ip firewall filter find where comment=$mkGuard and chain=output and action=drop and disabled=no and protocol=tcp and dst-address="${source}/32" and dst-port=8788 and out-interface="!wg-mkm"];
    :if (([:len $mkGuardId] != 1) || ([:len $mkGuardIds] = 0)) do={ :error "MKM: protecao de saida ausente"; };
    :if ([:pick $mkGuardIds 0] != [:pick $mkGuardId 0]) do={ :error "MKM: protecao de saida fora de ordem"; };
    :if ([:len [/interface wireguard find where name="wg-mkm" and disabled=no]] != 1) do={ :error "MKM: tunel indisponivel"; };
    :if ([:len [/interface wireguard peers find where interface="wg-mkm"]] != 1) do={ :error "MKM: peer inesperado"; };
    :if ([:len [/interface wireguard peers find where interface="wg-mkm" and public-key=$mkPeerKey and allowed-address="${source}/32" and disabled=no]] != 1) do={ :error "MKM: peer incorreto"; };
    :if ([:len [/ip address find where interface="wg-mkm" and address=($mkHost . "/32") and disabled=no]] != 1) do={ :error "MKM: endereco inesperado"; };
    :if (([/ip service get www disabled] = false) || ([/ip service get www-ssl disabled] = true) || ([/ip service get www-ssl port] != 8443)) do={ :error "MKM: REST fora do perfil gerenciado"; };
    :local mkOldName [/ip service get www-ssl certificate];
    :if ([:len [/certificate find where name=$mkOldName and fingerprint=$mkOldFingerprint and private-key=yes]] != 1) do={ :error "MKM: certificado ativo inesperado"; };
    :if ($mkOldName = $mkName) do={ :error "MKM: candidato ja selecionado"; };
    :local mkPost do={
        :local mkFetch [/tool fetch url=("http://${source}:8788/renewal/" . $1) src-address=$2 http-method=post http-header-field="Content-Type:application/json" http-data=$3 http-max-redirect-count=0 idle-timeout=5s output=user as-value];
        :return [:deserialize from=json value=($mkFetch->"data")];
    };
    :local mkDiscoveryBody [:serialize to=json options=json.no-string-conversion value={"reservationId"=$mkId;"token"=$mkToken}];
    :local mkPollBody [:serialize to=json options=json.no-string-conversion value={"reservationId"=$mkId;"renewalId"=$mkJob;"token"=$mkToken}];
    :if ([:len [/file find where name=$mkStateFile]] = 1) do={ :set mkState [/file get [find where name=$mkStateFile] contents]; };
    :if (([:len [/file find where name=$mkStateFile]] != 0) && (($mkState != "prepared") && (!($mkState ~ "^ready:[a-f0-9]+$")))) do={ :error "MKM: estado parcial; revisar localmente"; };
    :if ($mkState ~ "^ready:[a-f0-9]+$") do={
        :local mkReadyFingerprint [:pick $mkState 6 [:len $mkState]];
        :if (([:len $mkReadyFingerprint] != 64) || ([:len [/certificate find where name=$mkName and fingerprint=$mkReadyFingerprint and private-key=yes]] != 1)) do={ :error "MKM: candidato ausente"; };
        :put "MKM: candidato preparado; aguardando verificacao e troca controlada";
        :return 0;
    };
    :do {
        :local mkDiscovery [$mkPost "discover" $mkHost $mkDiscoveryBody];
        :local mkStatus ($mkDiscovery->"status");
        :if (($mkStatus != "idle") && (($mkDiscovery->"id") != $mkJob)) do={ :error "MKM: outra renovacao"; };
        :if ($mkStatus = "rejected") do={ :error "MKM: renovacao rejeitada"; };
        :if ($mkState = "") do={
            :if ($mkStatus != "csr_required") do={ :error "MKM: nao criar chave para job ja iniciado"; };
            :if ([:len [/file find where name=$mkCsrFile or name=$mkKeyFile or name=$mkLeafFile or name="certificate-request.pem" or name="certificate-request_key.pem"]] != 0) do={ :error "MKM: arquivos preexistentes"; };
            :if ([:len [/certificate find where name=$mkName or name=$mkTemplate]] != 0) do={ :error "MKM: objetos preexistentes"; };
            /file add name=$mkStateFile type=file contents="creating";
            /certificate add name=$mkTemplate common-name=$mkHost subject-alt-name=("IP:" . $mkHost) key-size=2048 key-usage=digital-signature,key-encipherment,tls-server;
            /certificate create-certificate-request template=$mkTemplate key-passphrase=$mkPass;
            :local mkCsr [/file get [find where name="certificate-request.pem"] contents];
            :local mkEncryptedKey [/file get [find where name="certificate-request_key.pem"] contents];
            :if (([:len $mkCsr] < 100) || ([:len $mkCsr] > 8192) || ([:len $mkEncryptedKey] < 100) || ([:len $mkEncryptedKey] > 8192)) do={ :error "MKM: material local incompleto"; };
            /file add name=$mkCsrFile type=file contents=$mkCsr;
            /file add name=$mkKeyFile type=file contents=$mkEncryptedKey;
            :if (([/file get [find where name=$mkCsrFile] contents] != $mkCsr) || ([/file get [find where name=$mkKeyFile] contents] != $mkEncryptedKey)) do={ :error "MKM: persistencia incompleta"; };
            /file remove [find where name="certificate-request.pem"];
            /file remove [find where name="certificate-request_key.pem"];
            /file set [find where name=$mkStateFile] contents="prepared";
            :set mkState "prepared";
        };
        :if ($mkStatus = "csr_required") do={
            :if (([:len [/file find where name=$mkCsrFile]] != 1) || ([:len [/file find where name=$mkKeyFile]] != 1)) do={ :error "MKM: arquivos de solicitacao ausentes"; };
            :local mkCsr [/file get [find where name=$mkCsrFile] contents];
            :if (([:len $mkCsr] < 100) || ([:len $mkCsr] > 8192)) do={ :error "MKM: CSR local invalida"; };
            :local mkCsrBody [:serialize to=json options=json.no-string-conversion value={"reservationId"=$mkId;"renewalId"=$mkJob;"token"=$mkToken;"csr"=$mkCsr}];
            :local mkSubmit [$mkPost "csr" $mkHost $mkCsrBody];
            :if ((($mkSubmit->"status") != "pending") || (($mkSubmit->"id") != $mkJob)) do={ :error "MKM: envio recusado"; };
            :set mkStatus "pending";
        };
        :if (($mkStatus != "pending") && ($mkStatus != "idle")) do={ :error "MKM: estado remoto inesperado"; };
        :local mkReply [$mkPost "poll" $mkHost $mkPollBody];
        :if (($mkReply->"id") != $mkJob) do={ :error "MKM: resposta de outro job"; };
        :if (($mkReply->"status") = "pending") do={ :put "MKM: assinatura pendente; repetir com mesmo RSC"; :return 0; };
        :if (($mkReply->"status") != "certificate_ready") do={ :error "MKM: certificado indisponivel"; };
        :local mkFingerprint ($mkReply->"fingerprint");
        :local mkLeaf ($mkReply->"certificate");
        :if (([:typeof $mkFingerprint] != "str") || ([:len $mkFingerprint] != 64) || (!($mkFingerprint ~ "^[a-f0-9]+$")) || ([:typeof $mkLeaf] != "str") || ([:len $mkLeaf] < 100) || ([:len $mkLeaf] > 16384)) do={ :error "MKM: resposta invalida"; };
        :if ([:len [/certificate find where name=$mkName]] = 0) do={
            :if ([:len [/certificate find where fingerprint=$mkFingerprint]] != 0) do={ :error "MKM: certificado ja existe com outro nome"; };
            :if ([:len [/file find where name=$mkLeafFile]] = 0) do={ /file add name=$mkLeafFile type=file contents=$mkLeaf; };
            :if ([/file get [find where name=$mkLeafFile] contents] != $mkLeaf) do={ :error "MKM: arquivo de certificado divergente"; };
            /certificate import file-name=$mkLeafFile name=$mkName trusted=no;
        };
        :local mkCandidate [/certificate find where name=$mkName and fingerprint=$mkFingerprint];
        :if ([:len $mkCandidate] != 1) do={ :error "MKM: candidato divergente"; };
        :if ([:len [/certificate find where name=$mkName and fingerprint=$mkFingerprint and private-key=yes]] != 1) do={
            :if ([:len [/file find where name=$mkKeyFile]] != 1) do={ :error "MKM: chave local ausente"; };
            /certificate import file-name=$mkKeyFile passphrase=$mkPass;
        };
        :if ([:len [/certificate find where name=$mkName and fingerprint=$mkFingerprint and private-key=yes]] != 1) do={ :error "MKM: chave nao vinculada"; };
        :if ([/ip service get www-ssl certificate] != $mkOldName) do={ :error "MKM: REST alterado externamente"; };
        :local mkCleanup [/file find where name=$mkCsrFile or name=$mkKeyFile or name=$mkLeafFile];
        :if ([:len $mkCleanup] > 0) do={ /file remove $mkCleanup; };
        :if ([:len [/certificate find where name=$mkTemplate]] = 1) do={ /certificate remove [find where name=$mkTemplate]; };
        /file set [find where name=$mkStateFile] contents=("ready:" . $mkFingerprint);
        :put "MKM: candidato preparado; certificado REST anterior preservado";
    } on-error={ :error "MKM: staging interrompido; preservar estado e revisar localmente"; };
}
`;
}

// Separate, secret-free opt-in transport setup. No change to existing services or
// firewall rules. Caller must review order, routes and exact match on RouterOS.
function generateRenewalTransportScript({reservationId,host,hubPublicKey,profile='lab'}) {
    validateId(reservationId);address(host,profile);validatePublicKey(hubPublicKey);
    const {source}=deploymentProfile(profile);
    const tag=`mkm-renewal-${reservationId}`;
    return `# MKM - transporte de renovacao, somente laboratorio autorizado
{
    :if ([:len [/interface wireguard peers find where interface="wg-mkm" and public-key="${hubPublicKey}" and allowed-address="${source}/32" and disabled=no]] != 1) do={ :error "MKM: peer inesperado"; };
    :if ([:len [/ip address find where interface="wg-mkm" and address="${host}/32" and disabled=no]] != 1) do={ :error "MKM: endereco inesperado"; };
    :if ([:len [/ip firewall filter find where comment="${tag}-egress" or comment="${tag}-reply"]] != 0) do={ :error "MKM: regras existentes; revisar"; };
    :if ([:len [/ip firewall filter find]] = 0) do={ :error "MKM: firewall nao provisionado"; };
    /ip firewall filter add chain=output action=drop dst-address=${source}/32 protocol=tcp dst-port=8788 out-interface=!wg-mkm comment="${tag}-egress" place-before=[:pick [/ip firewall filter find] 0];
    /ip firewall filter add chain=input action=accept in-interface=wg-mkm src-address=${source}/32 dst-address="${host}/32" protocol=tcp src-port=8788 connection-state=established comment="${tag}-reply" place-before=[:pick [/ip firewall filter find] 0];
    :put "MKM: protecao de transporte criada; validar antes de enviar credenciais";
}
`;
}
module.exports={generateRenewalStageScript,generateRenewalTransportScript};
