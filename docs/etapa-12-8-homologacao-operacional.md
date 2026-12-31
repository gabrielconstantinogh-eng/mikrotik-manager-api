# Etapa 12.8 — homologação integrada antes da produção

## 12.8.1 — revisão de composição e supervisão
Base API 0181e33, Electron f72b9ff. C.3.2 20/20 interativos,
Lote D 108/108 Electron e PostgreSQL/renovação aprovados.
Telegram e Brevo já receberam mensagens reais em laboratórios
12.4/12.5, inclusive incidentes físicos; não repetir esses ensaios
como se fossem inéditos. Falta o runtime integrado definitivo.

Revisão identificou lacuna: workerProcess recebia scope opcional,
mas o entrypoint não o fornecia. Agora compõe escopo restrito
por modo (publisher, telegram, email, digest), sem fallback aberto.
Composição do broker extraída para ensaio com seis arquivos
protegidos e factories sintéticas, sem abrir socket ou rede.
Probe systemd transitório inclui a sétima unit, enrollment,
com seis credenciais sintéticas e mesmas restrições selecionadas.
Não testa ainda ACL de socket real no systemd nem serviços finais.
REVIEWED_MODES vazio e REVIEWED=false permanecem intactos;
nenhum override, instalação de unit, migration ou merge.

## Critérios da próxima rodada
1. Regressão completa API, notificações, PostgreSQL e systemd probe.
2. Ensaio de runtime integrado com credenciais dedicadas, identidade,
   isolamento e provedor real; sem credenciais de produção no chat.
3. Revisão do fluxo Chat ID e confirmação via bot; preservar rate
   limiting, privacidade, deduplicação e prova de posse.
4. Revisão visual final Electron e testes de entrega real com opt-in.
5. Só então propor release gate revisado e plano 12.9 com backup,
   preflight, rollback e ativação gradual, mediante decisão explícita.

A revogação permanece definitiva; rebind futuro requer política
específica. Resumos vazios continuam bloqueados. Nenhuma promessa
de entrega exatamente uma vez. Testes desta revisão não executados.

## 12.8.2 — regressão e supervisão homologadas (30/12/2026)
Revisão c61e09d. Evidência fornecida pelo operador na VPS:
MKM_NOTIFICATION_SYSTEMD_PROBE=1 MKM_NOTIFICATION_PROCESS_LAB=0
bash deploy/notifications/test-workers-regression.sh.
Notificações: 261/261, zero falhas/skip, 8355,19 ms.
API: 963 testes, 955 aprovados, zero falhas, 8 ignorados,
39354,74 ms. PostgreSQL PASS, systemd estático PASS,
systemd transitório PASS (MKM_NOTIFICATION_SYSTEMD_PROBE_OK).
Marcador final MKM_STAGE12_6_REGRESSION_OK, 2m12s.
Logs: /tmp/mkm-notification-regression.PUmti5 e
/tmp/mkm-notify-systemd.nVFcSy (caminhos reportados; não inspecionados).
Encerra pendência da suíte completa da API do Lote D nesta revisão.
Process lab não foi repetido nesta rodada; evidências anteriores
C.3.1/C.3.2/D preservadas. Probe systemd com sete templates e
credenciais sintéticas não equivale ao runtime final com ACL
de socket e provedores reais. Produção e release gates intactos.
Próximo 12.8.3: preparar ensaio de credenciais dedicadas e
provedores reais com escopo limitado; não registrar segredos.
Agrupar revisão visual Electron com homologação integrada.

## 12.8.4 — resposta /start candidata
Migration 060 e grants estreitos: apenas poll reserva resposta /start,
HMAC do chat, 2 por chat/hora e 10 globais/minuto, dentro do orçamento
global Telegram 60/min e 3000/dia e pausa do provedor. Janelas fixas.
Recibo e reserva na mesma transação; envio após COMMIT, sem repetir
resultado externo incerto. Pode perder resposta em crash; novo /start
após limite. Somente chat privado e remetente válido; nenhuma vinculação
ou habilitação automática. Identificador retornado apenas no próprio chat.
Worker candidato opt-in na composição, entrypoint configura explicitamente,
release gate permanece fechado. Testes SQL e JS preparados, não executados.

## 12.8.3 — preflight de provedores
deploy/notifications/test-provider-preflight.sh solicita token e chave
sem eco, usa seis arquivos temporários 0600 em diretório 0700 e remove
ao sair. Chaves de cofre aleatórias de teste, nunca reutilizar como
credenciais de produção. Valida identidade getMe, ausência de webhook
e remetente ativo via GET /v3/senders. Não altera webhook, não consome
updates, não envia mensagens, não toca DB nem instala serviços.
Ausência de webhook não garante ausência de outro poller: usar bot
dedicado. Remetente ativo não garante entrega na caixa de entrada.
Referência: https://developers.brevo.com/reference/get-senders.
Teste unitário preparado, execução real pendente. Próxima fase:
integrar o broker/polling real a laboratório restrito de ponta a ponta.

### 12.8.3/4 — primeira homologação (revisão 04f75ad)
Operador reportou 3/3 testes JS, zero falhas, migrations 001–060,
MKM_TELEGRAM_START_BUDGET_OK, isolamento peer, recuperação de sessão
e MKM_STAGE_11_DATABASE_SECURITY_OK. Contratos locais aprovados.
Preflight externo encerrou após prompt do remetente, sem marcador.
Causa provável: regex do token executada isoladamente com set -e;
não comprovada, nenhum segredo inspecionado. Adicionado diagnóstico
sanitizado para formato e ERR, sem relaxar validação. Repetir somente
preflight de provedores; não repetir PostgreSQL ou testes JS agora.
Produção intacta. Validação externa permanece pendente.

### Preflight externo — diagnóstico ampliado
Revisão c980cbc: formato local passou e falha BREVO_SENDER_CHECK ocorreu
após identidade Telegram e ausência de webhook. Operador autorizou IPv4
no painel Brevo e repetiu, sem sucesso. Status HTTP ainda desconhecido.
Diagnóstico agora mostra status numérico, código de vocabulário fechado
e indicação categórica, sem mensagem original, token, chave ou endereço.
Teste sintético cobre recusa e sanitização. Não alterar autorização IP
nem relaxar preflight. Repetir apenas teste direcionado e preflight;
contratos PostgreSQL e Telegram previamente aprovados. Sem deploy.

### 12.8.3 — preflight externo aprovado
Operador confirmou em revisão fc57a09 (30/12/2026):
- Teste direcionado providerPreflight: 1/1, zero falhas.
- Chave anterior: HTTP 403 permission_denied; causa específica não comprovada.
- Nova chave dedicada: HTTP 401 unauthorized, IP_RESTRICTION.
- VPS com saída IPv4 e IPv6 públicas; autorização adicional do IPv6 no Brevo resolveu o bloqueio observado.
- MKM_PROVIDER_INPUT_FORMAT_OK, MKM_TELEGRAM_IDENTITY_OK,
  MKM_TELEGRAM_NO_WEBHOOK_OK, MKM_BREVO_ACTIVE_SENDER_OK,
  MKM_NOTIFICATION_PROVIDER_PREFLIGHT_OK.
- Bot validado: @MikrotikManagerAlertsBot.
Proteção IP mantida; nenhum segredo registrado. Para provisionamento futuro,
verificar endereços de saída IPv4/IPv6 efetivos e autorização do provedor.
Preflight somente leitura aprovado; não comprova envio com a nova chave,
recebimento de email, resposta /start real nem ausência de outro poller.
12.8.4: contratos JS e SQL aprovados anteriormente, teste real pendente.
Próximo: laboratório integrado com broker e polling reais, papéis restritos,
credenciais protegidas, sem alterações de produção. Gates permanecem fechados.

## 12.8.4/5 — laboratório integrado real candidato
Container network none, sem portas publicadas ou mounts do host.
Host usa credenciais temporárias 0600 e clients reais; sete processos
com papéis peer restritos comunicam-se via docker exec stdio.
Pareamento privado com nonce aleatório (3 minutos) autoriza um único chat
sem consultar Chat ID externo. Depois /start normal passa pelo poll real
e responde com identificador; confirmação segue broker existente.
Relay permite métodos fixos por papel, um e-mail explicitamente informado,
um chat pareado, no máximo 30 tentativas de envio por execução.
Outras atualizações Telegram reduzidas ao ID, sem conteúdo pessoal.
API e Electron continuam com contratos existentes. Incidente sintético
e recuperação são inseridos apenas na base descartável após os dois
destinatários verificados/habilitados; exige entrega registrada nos
dois canais. Aceitação não comprova recebimento; operador confirma.
Digest e manutenção iniciados, mas digest diário não forçado neste teste.
Sem implantação systemd real ou alteração dos gates. Implementação e
testes direcionados pendentes de execução na VPS.

### 12.8.4/5 — primeira rodada integrada real (86192ef)
Operador confirmou vinculação real e configuração na interface; testes
direcionados 4/4, pareamento, sete processos prontos, socket negado ao
papel email, API interativa pronta e polling verified=1. Ao inserir
incidente, workers permaneceram idle até timeout. Revisão identificou
omissão do switch capture_enabled (migration 046, default false);
processLabSeed já o ativa, mas fluxo interativo real não o fazia.
Correção exclusivamente no laboratório: exige configuração efetiva,
confirma isolamento network none/AutoRemove e marker, ativa captura em
fixture descartável validada, confirma captura de opened/resolved e
emite diagnóstico agregado de fila no timeout. Sem alterar grants,
migrations, política de alertas ou gates de produção. Base anterior
descartada pelo harness; nova rodada precisa de novo pareamento e
vinculação. Entrega real de alertas e históricos ainda pendentes.

### 12.8.4/5 — homologação integrada real aprovada (30/12/2026)
Revisão API f13c045; Electron candidato 6ea5fe3. Operador relatou sucesso
integral da vinculação/configuração e recebimento real dos quatro alertas.
Duração total 12m31s. Migrations e isolamento peer novamente aprovados;
pareamento privado, seis workers e broker prontos, socket negado ao papel
email, API interativa pronta, polling verified=1. A guarda de configuração
MKM_LIVE_CONFIG_INCOMPLETE impediu início prematuro; correção pela interface
seguida de MKM_LIVE_CONFIG_OK. Evidências finais:
- MKM_LIVE_CAPTURE_OK, MKM_LIVE_OPENED_CAPTURED,
  MKM_LIVE_BOTH_CHANNELS_OPENED_OK.
- MKM_LIVE_RESOLVED_CAPTURED, MKM_LIVE_BOTH_CHANNELS_RESOLVED_OK.
- Publisher completed=2; email delivered=2; telegram delivered=2.
- MKM_LIVE_INTEGRATED_ALERTS_OK, MKM_NOTIFICATION_PROCESS_LAB_OK.
Incidente e recuperação sintéticos; entrega e confirmação reais. O operador
relatou sucesso de todo o tutorial, incluindo configuração Electron; não
houve captura independente dos históricos. Nenhuma credencial ou senha
registrada. MKM_LIVE_PROCESS_EXIT telegram-poll apareceu entre os dois
marcadores finais durante encerramento; provável corrida de teardown,
não falha de entrega, mas encerramento limpo individual ainda não provado.
12.8.4/5 aprovadas quanto ao fluxo integrado de vinculação e alertas.
12.8.6: revisar teardown, evidências e regressão final; resumo diário não
forçado nesta rodada (há homologações anteriores). Runtime systemd real,
gates e implantação de produção permanecem pendentes. Sem merge/deploy.

## 12.8.6 — fechamento candidato
Revisão c92a17c: teardown anterior removia container sem aguardar relay.
Protocolo stop explícito independente da espera RPC, drena requisição
em andamento, não inicia novas chamadas, espera pool.end e saída de cada
um dos sete filhos (marcador stopped + exit 0), timeout 45s e falha fechada.
Script aguarda host antes da remoção do container; API interativa ainda
é encerrada pela remoção, não faz parte dos sete filhos do relay.
Testes unitários cobrem stop com RPC pendente, saídas e timeout.
Novo RELAY_SHUTDOWN usa mesmos processos/roles/docker stdio, providers
simulados, sem credenciais, e exercita stop durante getUpdates.
Regressão final proposta: MKM_NOTIFICATION_RELAY_SHUTDOWN_LAB=1
MKM_NOTIFICATION_SYSTEMD_PROBE=1 MKM_NOTIFICATION_PROCESS_LAB=0
bash deploy/notifications/test-workers-regression.sh; Electron npm test.
Não repetir enrollment real, carga/restart ou digest já homologados
sem alteração de lógica. Migrations/ACL novamente verificadas.
MKM_LIVE_RELAY_SHUTDOWN_LAB_OK e MKM_LIVE_ALL_PROCESSES_STOPPED_OK
são evidências novas esperadas. Execução ainda pendente. Plano de
implantação/rollback em etapa-12-9-plano-implantacao.md; gates intactos.

### 12.8.6 — encerramento da homologação aprovado (31/12/2026)
Evidências fornecidas pelo operador: API 092d2da, Electron 6ed9ad8.
Regressão consolidada VPS 3m26s: NOTIFICATIONS 267/267, zero falhas
ou skips (7775,565878 ms); API 969 testes, 961 aprovados, 8 skips,
zero falhas (40892,51307 ms). POSTGRES, RELAY_SHUTDOWN, SYSTEMD e
SYSTEMD_RUNTIME PASS, MKM_STAGE12_6_REGRESSION_OK. A suíte específica
está contida na suíte geral; não somar contagens. Logs reportados:
/tmp/mkm-notification-regression.xHoKGC e /tmp/mkm-notify-systemd.6vmyfB.
Relay: MKM_LIVE_ALL_PROCESSES_STOPPED_OK,
MKM_LIVE_RELAY_SHUTDOWN_LAB_OK, MKM_NOTIFICATION_PROCESS_LAB_OK;
sete processos encerrados, com getUpdates simulado em andamento.
Systemd: MKM_NOTIFICATION_SYSTEMD_PROBE_OK (sondas transitórias).
Electron: 108/108, zero falhas/skips, 6072,253414 ms, git diff --check
sem saída; warning MODULE_TYPELESS_PACKAGE_JSON não bloqueante.
Evidência anterior f13c045: quatro alertas reais recebidos, preservada.
12.8.1–12.8.6 concluídas no escopo de homologação. Não equivale a
liberação de produção: relay de laboratório, digest não forçado na
última rodada real, systemd definitivo e app principal ainda pendentes.
Próxima etapa 12.9: inventário somente leitura, revisão dos gates,
ensaio de backup/restore e plano de implantação específico. Não realizar
merge, instalação de serviços, migrations ou ativação automaticamente.
