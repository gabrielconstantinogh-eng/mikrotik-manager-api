const {validateId}=require('../provisioning/provisioningValidation');
const {address}=require('../wireguard/wireguardAdapter');

// Secret-free, one explicitly selected job. Never select a certificate by name alone.
function generateRenewalSwitchScript({reservationId,renewalId,host,previousFingerprint,fingerprint,profile='lab'}){
    validateId(reservationId);validateId(renewalId);address(host,profile);
    if(![previousFingerprint,fingerprint].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v))||previousFingerprint===fingerprint)
        throw Error('INVALID_RENEWAL_SWITCH_CONFIG');
    const name=`mkm-renewal-${reservationId}-${renewalId}`;
    return `# MKM - troca controlada de certificado; confirmar imediatamente na VPS
{
    :local mkName "${name}";
    :local mkOldFp "${previousFingerprint}";
    :local mkNewFp "${fingerprint}";
    :local mkHost "${host}";
    :local mkPrefix "";
    :if ([:len [/file find where name="flash" and type="directory"]] = 1) do={ :set mkPrefix "flash/"; };
    :local mkStateFile ($mkPrefix . $mkName . ".state");
    :if ([:len [/file find where name=$mkStateFile]] != 1) do={ :error "MKM: journal ausente"; };
    :if ([/file get [find where name=$mkStateFile] contents] != ("ready:" . $mkNewFp)) do={ :error "MKM: journal divergente"; };
    :if ([:len [/interface wireguard find where name="wg-mkm" and disabled=no]] != 1) do={ :error "MKM: tunel indisponivel"; };
    :if ([:len [/ip address find where interface="wg-mkm" and address=($mkHost . "/32") and disabled=no]] != 1) do={ :error "MKM: endereco inesperado"; };
    :if (([/ip service get www disabled] = false) || ([/ip service get www-ssl disabled] = true) || ([/ip service get www-ssl port] != 8443)) do={ :error "MKM: REST fora do perfil gerenciado"; };
    :if ([:len [/certificate find where name=$mkName and fingerprint=$mkNewFp and private-key=yes]] != 1) do={ :error "MKM: candidato invalido"; };
    :local mkCurrent [/ip service get www-ssl certificate];
    :if ($mkCurrent = $mkName) do={ :put "MKM: candidato ja selecionado; consultar confirmacao na VPS"; :return 0; };
    :if ([:len [/certificate find where name=$mkCurrent and fingerprint=$mkOldFp and private-key=yes]] != 1) do={ :error "MKM: certificado anterior divergente"; };
    :if ([/ip service get www-ssl certificate] != $mkCurrent) do={ :error "MKM: REST alterado externamente"; };
    /ip service set www-ssl certificate=$mkName;
    :if ([/ip service get www-ssl certificate] != $mkName) do={ :error "MKM: selecao nao confirmada; revisar localmente"; };
    :put "MKM: candidato selecionado; confirmar na VPS; nao retornar ao anterior sem verificar banco";
}
`;
}
module.exports={generateRenewalSwitchScript};
