# Etapa 8C.1B.4 — reintentos persistentes

Migration 019: tentativas, próxima execução, rejeição e código fechado na CSR. Fila exclui backoff/rejeição; store verifica novamente sob lock por reserva. A função restrita de falha usa o mesmo lock e ignora resultado de job emitido, inelegível ou fora da janela de retry. Acesso apenas do signer; listener recebe estado `rejected` autenticado, sem motivo interno, material ou segredo. O limite de 4 itens deixa de ser monopolizado por falhas recorrentes durante backoff.

Falhas temporárias têm atrasos de 1, 5, 15 e 60 min; quinta falha rejeita. CSR comprovadamente inválida, reuso de chave e retorno inválido de persistência são terminais. Erros genéricos do OpenSSL são temporários (não presumir CSR inválida quando a CA/host está indisponível). Conflitos de unicidade são temporários e limitados. Falha de conexão PostgreSQL durante registro é propagada, não registrada como sucesso. Contagem só persiste se SQL confirmar; crash antes do commit não consome tentativa. O flock existente serializa workers locais; não é lease distribuído nem teste de concorrência real. Após backoff, assinatura concorrente atrasada da mesma CSR pode vencer legitimamente se todas as condições atuais forem satisfeitas. Nenhum certificado antigo é revogado nem recibo modificado. Rejeição é terminal neste incremento: recuperação controlada pelo operador, substituição de CSR e renovação após expiração serão tratadas antes da ativação da automação. Não apagar histórico nem alterar relógio. Não habilitar timers ainda.

Teste SQL descartável exercita atrasos por fixture, repetição, rejeição, autorização, reentrada na fila e regressão de emissão/entrega. Material SQL sintético; testes OpenSSL existentes exercitam criptografia real. Não aplicar ao laboratório ativo. Não equivale a teste de concorrência real, systemd ou RouterOS.

## Homologacao — 09/12/2026

- 44 testes Node.js aprovados, zero falhas.
- Duracao: 4917,70656 ms.
- PostgreSQL 16: RENEWAL_RETRIES_POSTGRES_OK.
- Migrations 001 a 019 aplicadas em banco descartavel.
- Backoff, rejeicao terminal e auditoria validados.
- Certificado anterior e recibo de ativacao preservados.
- Nenhuma alteracao no laboratorio ativo.
