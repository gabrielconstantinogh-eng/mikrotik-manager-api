# Etapa 8C.1B.2 — emissão e entrega de renovação

Incremento interno após 017. A migration 018 associa o novo certificado à intenção por FK composta da reserva. O signer já existente valida a CSR e assina com SAN IP derivado da fila do banco. A assinatura é feita fora da transação: uma falha antes do commit pode desperdiçar uma assinatura, mas não publica o certificado. `mkm_renewal_store` usa o mesmo advisory lock por reserva, revalida CSR, destino, credencial, elegibilidade e chave inédita, e grava certificado, vínculo e auditoria atomicamente. Repetição do job não cria novo certificado; conflitos de unicidade falham fechados. O recibo e certificado anterior não são alterados. O signer é uma identidade confiável; não há endpoint que receba certificado assinado de um cliente.

Entrega por polling autenticado do ID exato da intenção, independente da view de certificado único depois da emissão. O futuro agente RouterOS deve persistir esse ID antes de submeter a CSR e retomar o polling após perda de resposta ou reboot; discovery 017 sozinho não recupera um job já emitido. IP vem do socket real; credencial e estado do peer são revalidados. Não retorna credenciais nem chaves. Revogação/rotação de credencial é operação DBA; a rotação preserva CSR já aceita conforme contrato 017.

A ação local `renewal` do Certificate Manager exige flags explícitas; não é habilitada por timer nem HTTP. A fila é limitada a quatro jobs por execução. Falha de assinatura fica pendente e contabilizada, sem revogação automática; política de backoff/rejeição, desbloqueio de CSR inválida e recuperação de job perdido/expirado precisam ser definidas antes de habilitar automação. Não há confirmação independente ou conclusão de rotação ainda. Assinatura de CSR real é coberta pela regressão do signer; a fixture SQL usa material sintético para testar transação, isolamento e idempotência sequencial, não é prova de concorrência real nem entrega TLS em hardware. Não instalar migration ou grants no laboratório ativo nesta rodada.

## Homologacao — 09/12/2026

- 35 testes Node.js aprovados, zero falhas.
- Duracao: 3406,676654 ms.
- PostgreSQL 16: RENEWAL_ISSUANCE_POSTGRES_OK.
- Migrations 001 a 018 aplicadas em banco descartavel.
- Emissao atomica, idempotencia e entrega autenticada validadas.
- Certificado anterior e recibo de ativacao preservados.
- Nenhuma alteracao no laboratorio ativo.
- Concorrencia real e renovacao em RouterOS ainda pendentes.
