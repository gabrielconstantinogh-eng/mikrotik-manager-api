# 8C.1F — renovação física e agendamento central

Homologação física de 09/12/2026, reserva 1, hEX lite RouterOS 7.22.2: canário não observado em 24 consultas de cada endpoint log/history/job (não prova sigilo). Migration 023 aplicada, worker idle. Renovação antecipada excepcional somente no laboratório, política normal restaurada antes de staging. CSR local, assinatura CA verdadeira, candidato 2 instalado, REST antigo preservado; job 1. Staging backup /root/mkm-8c1f-staging.NVg7zY. Troca via agente, verifier independente confirmou 17:15:29.530784 UTC, certificado 1 revogado no mesmo instante, certificado 2 válido até 09/03/2027 17:09:38 UTC. Coleta normal online 17:15:30.821 UTC. Backup /root/mkm-8c1f-confirm.vin7DP, catálogo verificado sem restauração. Sem timers. Revogação lógica para pinning MKM, não CRL global. Certificado antigo mantido no roteador.

Agendamento: reutilizar plan/sign existentes (15 min/15 s) e seu lock compartilhado; timer SSH por reserva a cada 60 s após término e verificador independente por reserva a cada 60 s após término. Não conceder role de confirmação à API, signer ou maintenance. Criar conta Linux e LOGIN PostgreSQL mkm_renewal_verify com peer local e membership explícito na role NOLOGIN mkm_certificate_verifier. Fornecer somente chave de criptografia do monitor, CA pública e acesso ao socket broker, não chave CA, SSH ou senha DB. Adaptar paths/grupo ao laboratório, validar ACLs e não habilitar listener HTTP. A configuração do verificador fica desabilitada por padrão. A confirmação pode ser tentada antes da troca, caso em que o pin novo falha; resultado negativo preserva o job e será reavaliado, sem rollback. Não considera falha de verificação confirmação. O timer não é autorização de novas reservas: instalar explicitamente por reserva com cadastro SSH ativo. Migration 024 acrescenta funções estreitas, sem acesso direto a tabelas nem mudanças de validade.

Limpeza do journal local somente após confirmação SQL e revogação simultânea do anterior, com binding e hash CSR verificados, dentro do mesmo flock da manutenção. Não apagar material de job ativo/rejeitado/ambíguo. Unlink não garante apagamento físico; backups/snapshots e arquivos temporários órfãos ainda exigem política de retenção. Não remove certificados antigos no roteador; planejar limpeza controlada antes de operação de longo prazo. Não altera o recibo de ativação. Não há recuperação automática de estado parcial irreversível.

A automação futura exige autorização permanente de read,ssh,write,ftp no grupo de manutenção, com FTP desativado e SSH restrito ao hub. Isso concede poderes amplos e não equivale a ACL de comandos no RouterOS. A implantação deve ser opt-in no laboratório, manter as chaves isoladas e validar a execução idle dos timers; a renovação física já foi demonstrada por passos coordenados, não por timers no vencimento natural. Não extrapolar homologação de um equipamento para produção em massa. Não instalar timers nem modificar banco ativo neste incremento.

## Homologacao — 09/12/2026

- 14 testes Node.js aprovados, zero falhas.
- Duracao: 1074,859039 ms.
- MAINTENANCE_RENEWAL_SCHEDULING_POSTGRES_OK.
- Migrations 001 a 024 validadas em PostgreSQL descartavel.
- Limpeza seletiva de journals confirmados validada.
- Implantacao permanente dos timers pendente.
