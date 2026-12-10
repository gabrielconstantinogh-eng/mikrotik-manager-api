# Suporte — divergência de certificado TLS após renovação

## Sintoma

Equipamento gerenciado apresenta Erro TLS no monitoramento, embora WinBox e SSH possam continuar operacionais. O monitor continua tentando coletar dados, mas recusa a identidade TLS não autorizada. Não confundir esse sintoma com indisponibilidade total do equipamento.

## Caso homologado em 10/12/2026

LAB-FINAL, equipamento 3, reserva 4, RouterOS 7.22.2, ambiente isolado de laboratório. O journal de mkm-lab-monitor.service apresentou 400 ocorrências de ERR_TLS_MKM_CERTIFICATE_REVOKED. O certificado 5, revogado no PostgreSQL às 04:36:30 UTC, era apresentado por www-ssl. O certificado 6 estava autorizado, com validade até 10/03/2027. O operador restabeleceu o certificado correto e confirmou retorno das métricas, estado online e encerramento automático do incidente. A causa da regressão da seleção do certificado ainda não foi determinada. Não atribuir ao gateway sem evidência.

## Diagnóstico (somente leitura)

Exemplo específico do laboratório; em outro ambiente, confirmar serviço, banco, porta, reserva e endereço antes de executar. Não copiar valores de um cliente para outro.

```bash
journalctl -u mkm-lab-monitor.service --since "2 hours ago" --no-pager |
  grep -oE 'ERR_TLS_[A-Z0-9_]+|ERR_SSL_[A-Z0-9_]+|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|UNABLE_TO_[A-Z0-9_]+|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT' |
  sort | uniq -c

runuser -u postgres -- psql -X -w -h /run/postgresql -p 55432 \
  -d mkm_routeros_lab -P pager=off -v ON_ERROR_STOP=1 -c "
SELECT id, fingerprint_sha256, not_before, not_after, revoked_at
FROM public.provisioning_certificates
WHERE reservation_id=4 ORDER BY id;"

timeout 10 ip netns exec mkm-vpn openssl s_client \
  -connect 10.10.0.4:8443 </dev/null 2>/dev/null |
  openssl x509 -noout -dates -subject -issuer -fingerprint -sha256

date -u
```

A leitura por s_client acima identifica o certificado apresentado; não é validação de confiança. Comparar SHA-256 sem separadores, validade e reserva. ERR_TLS_MKM_CERTIFICATE_REVOKED significa que o certificado não consta do conjunto permitido; isoladamente não prova revogação histórica. Neste caso, a comparação com o registro 5 revogado comprovou isso.

## Recuperação assistida

Exigir operador autorizado, acesso administrativo independente ao roteador, janela de mudança e ausência de renovação concorrente. Confirmar que o certificado autorizado está vigente, corresponde ao IP e à CA esperados, possui chave privada no roteador e é unívoco. Se houver sobreposição de certificados autorizados, job pendente ou inconsistência, interromper e escalar para revisão do fluxo de renovação.

No terminal administrativo local:

```routeros
/ip service print detail where name=www-ssl
/certificate print detail where fingerprint="961abe0c8ce8521b7e1d093e6120d68f470b8396637008385c13104d9ca2a339"
```

Somente neste caso, após conferir nome real, fingerprint e flag K, e confirmar seleção antiga, a correção é:

```routeros
/ip service set www-ssl certificate=mkm-renewal-4-2
```

O nome acima é específico do job de laboratório; nunca presumir o nome em outro roteador. Se o objeto estiver ausente, sem chave, ou já selecionado, não repetir a troca às cegas. Não alterar firewall, porta ou outras propriedades do serviço. Não voltar ao certificado revogado como rollback. Escalar se a recuperação falhar.

## Critérios de encerramento

- Certificado efetivamente apresentado corresponde ao autorizado no banco.
- Monitoramento normal volta a validar cadeia, identidade e pin, sem exceções de segurança.
- Coletas recentes e métricas retornam; estado online e incidente TLS encerrado.
- Registrar IDs, horários UTC, fingerprints públicos, procedimento e resultado no ticket de suporte. Não registrar senhas, tokens, chaves privadas ou dumps.
- Não reautorizar certificado revogado, desabilitar TLS, gerar nova chave ou reprovisionar como primeira resposta.

## Pendência de engenharia

Investigar a origem da regressão e a durabilidade da seleção após renovação. Avaliar detecção de divergência e recuperação assistida com autorização e auditoria, sem aceitar certificado antigo. Não há autocorreção implementada por este documento. O procedimento foi validado no caso descrito, não em todos os tipos de falha TLS.
