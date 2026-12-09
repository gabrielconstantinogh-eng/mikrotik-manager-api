# Provisionamento — etapa 8C.1A: planejamento de renovação

Base: 7a0842f (recuperação operacional da etapa 8B homologada). Esta etapa adiciona somente o planejamento transacional. Nenhuma migration aplicada ao laboratório ativo; sem rota HTTP, timer, emissão, instalação ou revogação automática.

## Contrato

- Migration 016 cria `provisioning_certificate_renewals`: intenção durável, uma por certificado anterior, FK composta garante que o certificado pertence à mesma reserva. Preserva o recibo de ativação original. Não representa renovação concluída.
- Elegibilidade: ativação existente e vinculada ao equipamento, IP consistente, monitoramento habilitado na porta 8443, pool habilitado, peer presente/instalado, um único certificado não revogado e não expirado, já válido e vencendo em até 30 dias. Certificados expirados e sobreposição existente ficam fora desta etapa; recuperação exige fluxo próprio.
- Funções SECURITY DEFINER com search_path fixo, EXECUTE público revogado; somente a conta restrita do Certificate Manager recebe EXECUTE. Nenhuma credencial de monitoramento, chave privada, token ou PEM é devolvida. A tabela e a view não são concedidas diretamente.
- Planejamento usa o mesmo advisory lock por reserva do Certificate Service, reconsulta elegibilidade e grava intenção/auditoria na mesma transação; unicidade garante idempotência. A elegibilidade é um snapshot, não autorização para assinar ou trocar certificados: etapas futuras devem revalidar estado e credenciais antes de qualquer efeito. Retry de uma execução parcial é seguro; planos já registrados não entram novamente na lista. A janela usa horário do PostgreSQL. O serviço opt-in retorna contagens e limita a lista a 251 reservas. Não é chamado por nenhum processo em produção.

## Próximos incrementos

Credencial individual de renovação separada do bootstrap e da conta REST, vinculada à reserva e IP real do WireGuard. Definir provisionamento e rotação do segredo, CSR nova e idempotente, estados de entrega e confirmação, recuperação de falha parcial e expiração; signer separado e revisão de locks. RouterOS usa script local agendado com permissões mínimas necessárias, nunca ampliar a conta mkm-monitor. Validação independente do fingerprint exato do novo certificado em conexão TLS antes de revogar o anterior; manter possibilidade de rollback. CA e chave privada do roteador permanecem isoladas. Instalação inicial controlada para equipamento já ativo. Nenhum token bootstrap reutilizado. Não reduzir validade/alterar relógio do lab para forçar renovação.

## Testes

Quatro testes Node novos, regressões de Certificate Manager, Monitor Transport e REST Client. Fixture SQL em PostgreSQL descartável sem rede, migrations 001–016, role real do signer e grants novos. Verifica janela, exclusão de não ativados, pool/peer/monitor desabilitados, expirados/revogados, sobreposição, idempotência sequencial, vínculo composto, ACL e auditoria, sem revogação ou alteração do recibo. Não comprova concorrência em PostgreSQL, assinatura renovada em hardware, cron ou instalação. Resultados do executor serão registrados depois.

## Homologacao — 09/12/2026

- 26 testes Node.js aprovados, zero falhas.
- Duracao: 3713,706328 ms.
- PostgreSQL 16 descartavel: RENEWAL_PLANNING_POSTGRES_OK.
- Migrations 001 a 016 aplicadas com sucesso no banco de testes.
- Planejamento, elegibilidade, auditoria e permissoes validados.
- Nenhuma alteracao no laboratorio ativo.
- Concorrencia real e renovacao fim a fim ainda pendentes.
