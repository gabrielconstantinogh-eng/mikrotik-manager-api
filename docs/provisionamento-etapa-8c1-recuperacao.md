# Etapa 8C.1 — recuperação administrativa de solicitações rejeitadas

Migration 020: preserva o job e CSR rejeitados; marca o job anterior como substituído e cria um novo ID com vínculo `replaces_renewal_id`. A unicidade parcial permite apenas um job não substituído por certificado anterior. A função `mkm_renewal_recover(reservation_id,renewal_id)` é exclusiva do DBA (não conceder à API, listener ou signer); retorna o novo ID ou NULL se não elegível. Auditoria no mesmo commit registra os IDs e a identidade SQL de sessão, não um usuário da aplicação. Executar somente após diagnóstico/correção da causa da rejeição, por operador autorizado com acesso DBA. Repetição do ID anterior retorna NULL, sem duplicação. Não há endpoint administrativo nem reset de tentativas por dispositivo. Nenhum certificado ou recibo é revogado/alterado. Os hashes de CSR históricos continuam únicos; a nova CSR deve ser distinta, e a política de SPKI existente impede reuso de chaves já certificadas. Chaves de CSRs rejeitadas não são registradas como SPKI; o futuro script RouterOS deve gerar chave nova.

Recuperação exige CSR terminalmente rejeitada, job sem emissão e não substituído, credencial ativa, equipamento ativado/monitorado, peer autorizado/instalado e certificado anterior ainda válido e elegível sem sobreposição. Mesmo lock por reserva e rechecagem de elegibilidade; resultados atrasados do job antigo são descartados; discovery seleciona apenas job atual, polling antigo continua rejeitado se a autenticação for válida. Não recupera certificado expirado, job emitido mas não instalado, chave local perdida ou credencial revogada; esses fluxos exigem tratamento separado. Não habilitar timers nem aplicar no lab ativo. SQL sintético e regressão focada não equivalem a concorrência multi-sessão, assinatura integrada no PostgreSQL, execução systemd ou RouterOS físico.

Teste em duas bases descartáveis clonadas antes das fixtures: regressão 019 e recuperação 020. Sem dependências npm novas. Nenhuma mudança no listener HTTP ou no roteador neste incremento. Para futura automação, o cliente precisa redescobrir o job ao receber rejeição e abandonar somente material temporário próprio, mantendo o certificado ativo; confirmação/rollback de instalação permanece pendente.

## Homologacao — 09/12/2026

- 44 testes Node.js aprovados, zero falhas.
- Duracao: 3771,154417 ms.
- RENEWAL_RETRIES_POSTGRES_OK.
- RENEWAL_RECOVERY_POSTGRES_OK.
- Migrations 001 a 020 validadas em PostgreSQL descartavel.
- Recuperacao administrativa e preservacao do historico validadas.
- Nenhuma alteracao no laboratorio ativo.
