# 8C.2–8C.4 — ciclo de vida (primeiro incremento)

Migration 025, contratos internos DBA-only, sem HTTP ou instalação automática. A solicitação bloqueia o pool, encerra bootstrap, revoga credenciais de renovação/manutenção e todos os pins TLS, desabilita monitoramento e remove credenciais cifradas do banco, pede ausência ao agente WireGuard existente. Não apaga métricas, auditoria, chaves públicas ou recibos. Revogação lógica do pin MKM, não CRL global; não remove usuário/chave/certificado no RouterOS. Sessões já abertas podem durar até encerramento/remoção do peer. Repetição é idempotente.

A finalização exige observação `absent` recente posterior à solicitação, sem conflito, com lock global do agente. A reserva muda para `retired` e deixa a fila WireGuard; chave pública permanece única e não pode ser reutilizada. A reserva fica em quarentena até liberação explícita. A liberação de reserva nunca ativada exige inspeção do hub (chave ausente e nenhum AllowedIPs sobreposto), atestação DBA recente, ausência de equipamentos/ativação, e pool originalmente habilitado. Não liberar IP de equipamento que já tem recibo/host histórico; até implementação de arquivamento e gateway, preservar IP para evitar confusão com caches do desktop. Não reativar pool previamente desabilitado. Reservas sem chave, expiradas ou canceladas pelo novo contrato, liberam a lease sem intervenção no kernel. Expiração de bootstrap não ativado (inclusive provado/abortado) entra na mesma quarentena; nunca expirar reserva ativa. Reservas antigas sem sessão de bootstrap precisam de revisão humana. A função de expiração é limitada a 50 itens e não é agendada nesta entrega. Falha ou conflito não libera endereço. O agente antigo já suporta `desired_state=absent`; a checagem dele verifica a ausência da chave, não ausência de sobreposição de outro peer, exigida adicionalmente para liberar IP.

Funções executadas apenas por DBA local autorizado; actor ID registra o operador de negócio, não autentica o DBA. Sem grants a runtime. Teste usa observações sintéticas, sem kernel ou RouterOS. Atestação de kernel é uma fronteira de confiança administrativa: verificar namespace/hub esperado, chave e AllowedIPs sem sobreposição antes de chamar a função, não realizar alterações manuais concorrentes. Não alterar o hub diretamente. Antes de desprovisionar equipamento real, parar os timers por reserva e verificar inexistência de sessão de manutenção em execução. Remoção de chaves SSH locais, journals rejeitados, arquivos de certificado no RouterOS, desligamento de timers por reserva, status no desktop e arquivamento/liberação de IP de equipamento ativo ficam para a homologação operacional seguinte. O trigger impede reativação do monitor, mas relatórios antigos do CRUD ainda podem mostrar recibo histórico como ativo; não disponibilizar produto antes da integração do status. Nenhum deploy neste incremento.

## Operador local

`scripts/provisioning-lifecycle.js` exige root, `MKM_LIFECYCLE_ENABLED=1`, `MKM_LIFECYCLE_DB_NAME`, `MKM_LIFECYCLE_DB_PORT`, `MKM_LIFECYCLE_DB_SOCKET=/run/postgresql` e autorização explícita `--apply` para mutações. Comandos: `status ID`, `request ID ACTOR --apply`, `finalize ID ACTOR --apply`, `expire LIMITE --apply`, `release-abandoned ID ACTOR --apply`. Liberação exige também `MKM_LIFECYCLE_HUB_PUBLIC_KEY` previamente conferida e consulta somente leitura de `wg show` no namespace mkm-vpn/interface mkm-hub. Não envia comandos de remoção; o agente reconciliador existente continua responsável. A verificação real do kernel ocorre antes da transação SQL, não atomicamente; não executar alterações manuais ou outros reconciliadores fora do lock durante a liberação. Não instalar o comando no runtime público.

## Homologacao — 09/12/2026

- 3 testes Node.js aprovados, zero falhas.
- Duracao: 146,563371 ms.
- PROVISIONING_LIFECYCLE_POSTGRES_OK.
- Migrations 001 a 025 validadas em PostgreSQL descartavel.
- Revogacao, isolamento e quarentena validados.
- Nenhuma alteracao no laboratorio ativo.

## Homologacao operacional — 09/12/2026

- REAL_WIREGUARD_PEERS_INSTALLED_OK.
- REVOCATION_AND_QUARANTINE_OK.
- REAL_WIREGUARD_PEERS_REMOVED_OK.
- REAL_KERNEL_RELEASE_AND_HISTORY_OK.
- LIFECYCLE_REAL_KERNEL_OK.
- MIGRATION_025_LAB_OK.
- MikroTik fisico preservado e monitoramento online.
- Quatro timers de renovacao com disparos recorrentes.
- Certificado ativo ID 2 preservado.
- Backup: /root/mkm-8c2-4-deploy.VxN8di.

Ciclo de vida central homologado no kernel real descartavel.
Operacoes administrativas locais, sem endpoint destrutivo publico.
Limpeza fisica no RouterOS e integracao ao desktop permanecem
pendentes. Expiracao ainda nao possui agendamento proprio.
