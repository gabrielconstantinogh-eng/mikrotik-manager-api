# 8C.1E.4 — ponte de renovação SSH

Migration 023 adiciona modo de autorização `ssh` (opt-in DBA, hash nulo) ao cadastro de renovação; modo `http` exige hash não nulo e preserva contratos anteriores. Não converter cadastros com jobs ativos; migração não converte nenhum cadastro existente. O listener HTTP não autentica modo SSH. A função `mkm_maintenance_renewal(reserva,job,csr,hash)` permite descoberta, submissão idempotente e leitura do certificado emitido para job atual; só mkm_maintenance recebe EXECUTE. Sem acesso direto às tabelas, chave CA ou credenciais REST. O assinador continua verificando CSR, digest, chave nova e política de emissão. O verificador permanece separado. A consulta sem job recupera emissão ainda não confirmada após perda do ID local; não confundir isso com recuperação de chave local perdida. Revogação do cadastro SSH bloqueia fila, armazenamento e confirmação; lock por reserva e locks de linhas preservam estado durante transações. Não revoga sessões SSH já estabelecidas. Snapshot da confirmação inclui modo e pin. Não instalar listener HTTP, nem habilitar timers neste incremento.

Fixture SQL usa material sintético, não substitui assinatura ou teste SSH real. O probe físico anterior foi aprovado com CA descartável. Próximo: implementar orquestrador, validação canário de logs/jobs, persistência segura de passphrase na VPS por job (nunca no argv ou em arquivo do roteador), importação retomável, verificador e agendamento. Certificados reais ainda não foram renovados. A conta SSH permanece read,ssh até a próxima homologação controlada. Sem implantação ou nova permissão no banco ativo.

## Homologacao — 09/12/2026

- 21 testes Node.js aprovados, zero falhas.
- Duracao: 496,760363 ms.
- MAINTENANCE_RENEWAL_BRIDGE_POSTGRES_OK.
- RENEWAL_CONFIRMATION_POSTGRES_OK.
- Migrations 001 a 023 validadas em PostgreSQL descartavel.
- Compatibilidade do protocolo anterior preservada.
- Nenhuma alteracao no laboratorio ativo.
