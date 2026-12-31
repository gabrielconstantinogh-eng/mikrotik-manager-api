# Etapa 12.9 — plano de implantação e rollback (candidato)
Status: planejamento, **não autorizado para execução**. A conclusão 12.8.6
não libera automaticamente produção. Branch feature/stage-12-notifications.
Revisões de evidência real: API f13c045, Electron 6ea5fe3. Alteração de
teardown c92a17c sujeita à regressão final.

## 1. Critérios de entrada
- Evidência de regressão final API, notificações, PostgreSQL, relay
  descartável, systemd estático/transitório e Electron no mesmo conjunto
  de revisões, com skips condicionais identificados e zero falhas.
- Inventário somente leitura do host: serviço API, versão/schema do
  PostgreSQL, owner/roles, pg_hba/pg_ident efetivos, caminhos, Node,
  recursos, espaço, unidades e situação de monitoramento/backup.
- Confirmar backup recuperável em ambiente isolado antes de aplicar
  migrations; incluir DB, versões de código, configs/ACL, credenciais
  existentes e chaves do vault em backup cifrado separado. Não enviar
  arquivos ou segredos ao chat. RPO/RTO e janela acordados com operador.
- Revisar migrações faltantes a partir do schema real; nunca presumir
  que migrations 001–060 do laboratório já existem no host principal.
- Aprovação explícita do operador após apresentar diff e plano concreto.

## 2. Bloqueios e lacunas a fechar na 12.9
- REVIEWED_MODES=[] em workerProcess.js, REVIEWED=false no entrypoint
  enrollment; condição runtime-reviewed nas sete units; flags default 0.
  Não remover em bloco, não criar marcador antes de revisão e testes
  da composição de produção. Não usar o relay de laboratório em produção.
- O sysusers candidato lista seis contas, falta incluir mkm_notify_enroll
  em provisionamento revisado. API OS account precisa de associação
  exclusivamente ao grupo do broker; testar acesso Unix 0750/0660 e negação
  por usuários estranhos. Confirmar os sete usuários sem login e sem root.
- Electron notificationHandlers ainda bloqueia todo ambiente não lab
  e app empacotado. Criar contrato de liberação de produção explícito,
  verificar sessão, IPC, perfil, endpoint e ausência de credenciais no
  renderer; não reutilizar URL loopback de lab ou flags de lab.
- App principal usa três flags MKM_NOTIFICATION_API_ENABLED,
  MKM_NOTIFICATION_CONFIG_ENABLED, MKM_NOTIFICATION_ENROLLMENT_API_ENABLED.
  Validar o app completo e suas dependências na configuração real.
- Probe systemd transitório não é integração final systemd/peer/providers.
  Validar credenciais 0600, LoadCredential, usuários, RLS, recursos,
  socket local, saída HTTPS IPv4/IPv6, timeouts e monitoramento de journald.
- Verificar bot dedicado, sem webhook/outro consumidor; sender ativo,
  permissões mínimas Brevo e IPs de saída permitidos. Chaves de vault
  independentes e persistentes, política de rotação/recuperação; jamais
  reutilizar vault descartável ou sobrescrever chave de dados existentes.
- Limitações conhecidas: digest de cobertura registrada, send_empty=false,
  sem rebind de contato revogado, não exactly-once; WAN exige evidência
  verificada, políticas conservadoras. Revisar capacidade/CPU/RSS real.
  Entrega imediata 4/4 aprovada no lab; digest não forçado na última rodada,
  histórico visual por relato do operador, não captura independente.

## 3. Sequência de implantação a detalhar após inventário
1. Janela acordada, backup verificado, registrar versões/estado e rollback.
2. Ensaiar migrações/owner/grants/peer no clone da base atual. Verificar
   que grants não ampliam API e que roles não acessam outros DBs ou TCP.
3. Preparar diretórios e release isolado, dependências e units versionadas;
   instalar apenas mediante aprovação, serviços desabilitados, capture=false.
4. Provisionar contas/ACL/credenciais e testar identidades e preflight sem
   ligar captura. Validar configuração efetiva do PostgreSQL antes de reload.
5. Liberar gates em revisão separada; testar broker/poll, API de leitura,
   configuração e enrollment com conta de operador. Não enviar alertas
   a contatos não verificados/autorizados.
6. Validar workers por modo, limites, saúde, monitoramento e Electron.
   Captura permanece false até todos os componentes essenciais estarem prontos.
7. Ativar captura gradualmente com destinatários e equipamentos explicitamente
   autorizados. Não fazer backfill de incidentes históricos; observar
   transições, outbox, entregas, pausas e impacto no monitoramento.
8. Confirmar alertas e recuperação, persistência após restart, digest elegível
   e histórico; documentar resultados antes de ampliar escopo.

## 4. Critérios de interrupção e rollback
Interromper em qualquer perda de monitoramento, falha de migrations/ACL,
destinatário inesperado, exposição de segredo, identidade divergente,
fila sem progresso, falha persistente de provider ou pressão de recursos.
Antes de ativar, definir baselines e limiares a partir do host (não inventar).
- Conter: parar entrada de novas notificações com switch capture=false via
  DBA autorizado; desabilitar rotas de escrita/enrollment conforme necessidade.
- Parar publisher e workers/broker de modo controlado, aguardar operações
  em voo; em envio indevido, priorizar contenção do provedor. Não prometer
  retirar mensagens já aceitas. Registrar contagens e estados sanitizados.
- Preservar inbox/outbox, recibos, leases, provas e chaves; não apagar filas
  nem reenviar jobs ambíguos, não resetar buckets/offsets na produção.
- Reverter release e flags/units, ACL/peer/config conforme inventário e
  ensaio. Validar API, VPN, PostgreSQL e monitoramento original.
- Não executar downgrade/destruição de schema automaticamente. Backup
  restore é último recurso com decisão explícita e avaliação de writes
  posteriores/RPO; recuperar em isolamento antes de promover.
- Investigar e reconciliar pendências antes de reativar. Novo opt-in.

## 5. Entregáveis ainda necessários
Inventário real (somente leitura), relatório de lacunas, scripts específicos
de implantação/rollback revisados e ensaiados, decisão explícita de release,
verificação dos serviços definitivos. Este documento não é um script
executável e não afirma aprovação para produção.

## 12.9.1 — inventário inicial
GitHub consultado: API main 151e49e (migrations até 038), feature
c392dbf; Electron main e15dcce, feature f8ac499. Branch não prova
versão em execução: cutover anterior separou checkout/.env e release
via ExecStart/drop-in. Não presumir que o checkout atual seja runtime.
Regressão final 12.8.6 aprovada conforme documento de homologação.
Script deploy/notifications/inventory-primary.sh somente leitura,
executado no checkout de regressão, consulta systemd/proc apenas
metadados e entrypoint JS filtrado, recursos, owners/roles, migrations,
resumo HBA/ident, metadados de credenciais e backup, health local.
PostgreSQL fixo socket/5432/mikrotik_manager com BEGIN READ ONLY,
timeout curto e ambiente limpo. Nenhum dump, conteúdo .env, chave,
token, hashes de senha, endereço de equipamento ou usuário de app.
Não executar prepare/promote antigos: possuem pré-condições de outra
etapa. Inventário ainda não executado; diagnóstico e comparação com
requisitos ficam condicionados à saída do operador. Não prova backup
recuperável, nem ACL efetiva de cada worker, nem capacidade de produção.
