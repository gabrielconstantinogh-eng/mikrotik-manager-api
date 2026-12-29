# Etapa 12.6 — runtime permanente de notificações

Base homologada: 49ccfc9 (896 testes, 888 aprovados, 8 condicionais,
zero falhas), documentação encerrada em 468df35. Sem deploy.

## Plano
12.6.1 supervisor; 12.6.2 credenciais; 12.6.3 roles/ACL; 12.6.4
publicação transacional; 12.6.5 composição dos workers; 12.6.6 rate limit;
12.6.7 manutenção/retenção; 12.6.8 systemd/observabilidade; 12.6.9 regressão
e reinícios; 12.6.10 laboratório integrado. Decisões provisórias até homologação.

## Lote 12.6.1–12.6.2
Supervisor opt-in, execução serial, AbortSignal para parar entre ciclos,
espera abortável, backoff local e retry-after (até 24h por espera), logs
estruturados somente de estados permitidos, sem erro bruto, identidade
divergente encerra. Não interrompe à força transações em curso.
Dependências devem ter timeout próprio. Nenhum timer inicia na importação.
Credenciais em arquivos exclusivos LoadCredential do systemd, leitura
limitada, recusa symlink/permissões de grupo/outros, chaves base64
independentes, validação de identidade Telegram. Manutenção sem segredos.
Sem .env, CLI secret ou chave real no Git. Ainda não provisiona arquivos,
criptografia em repouso ou rotação; planejar backup das chaves do vault
antes da ativação. Roles planejadas por modo e conexão Unix fixa,
desativada por padrão; não são roles criadas nem grants concedidos.
Não conectar Pool até revisar ACL/RLS e configuração libpq/pg.
10 testes unitários novos preparados, execução pendente.
Próximo lote: autorização por canal e funções/grants mínimos, integração
com escritor real; não ativar serviços nem instalar units nesta fase.

## Lote 12.6.3–12.6.4 — fundação ACL e captura transacional
Migration 046, desligada por padrão. Trigger SECURITY DEFINER com search_path
fixo, sem SQL dinâmico, captura INSERT aberto/pontual e primeira resolução
dos tipos permitidos em monitoring_events, atomicamente com o evento.
Cobre writers existentes sem modificar serviços JS. Rollback do evento
reverte captura. Nenhum I/O externo, fanout ou leitura de destinatário no
trigger. Falha SQL da captura reverte transação quando habilitada: não
engolir perda de intenção. Operação deve monitorar esse risco.
Recuperação de qualidade não reutiliza pathVerified da abertura; evidência
WAN routeScope permanece falsa até integração confiável. Não retroalimentar
eventos anteriores à ativação; resolução de incidente anterior pode ser
capturada, política futura decide se notifica. Não há backfill.
WAN transition repository ainda é lab-only: trigger não ativa coletor WAN.
Inbox guarda IDs e evidência mínima; retenção/decommission deve tratar FK.
ACL candidata separada da migration, seis roles NOLOGIN, NOINHERIT sem
BYPASSRLS. RLS separa Telegram/email em outbox e recipients, grants de
colunas para entrega, manutenção sem ciphertext, publisher somente leitura
inbox por ora. Peer fragments separados, não instalados. Poll proof,
scheduler/materializer, fanout, autorização de equipamento e lock/audit
contracts ainda não possuem grants suficientes; NÃO habilitar login.
RLS/grants definitivos e testes de execução sob roles ainda pendentes.
Não conceder UPDATE users.is_active só para FOR SHARE. Preferir funções
estreitas revisadas para locks. Trigger de captura não concede direitos
diretos novos à API. Não afirmar fanout transacional já pronto: intenção
de transição durável na transação original, distribuição em transação
posterior será 12.6.5. Escopo de destinatários precisa ser explicitamente
definido antes de distribuir; não presumir autorização global.
Dois rehearsals SQL adicionados ao harness descartável, execução pendente.
Novo modo publisher sem credenciais de provedor. Nenhuma implantação.

## 12.6.5 — composição e publisher (primeiro lote)
Composição injetável dos seis modos, desligada por padrão. Supervisor
executa worker Telegram, polling, email urgente, scheduler/materializer/
delivery digest, sweeps e publisher. Telegram valida identidade antes de
claim e revalida escopo por callback na entrega (default legado preservado
para laboratório). Publisher serializa via advisory xact lock, seleciona
uma inbox pendente, distribui até 100 destinatários explicitamente
autorizados, e marca processado na mesma transação. Rollback integral
em falha. Expira transições com mais de 5min; não reconstitui abertura já
resolvida. Sem I/O externo na transação. Evidência WAN e completude
histórica permanecem conservadoras; recorrência não é inferida no runtime.
Sem resolver de escopo operacional ou grants adicionais neste lote.
Callbacks são contratos internos a implementar, não flags HTTP.
Não há entrypoint de produção: roles NOLOGIN e locks/grants de publisher,
poll e digest ainda insuficientes. Precisamos completar resolver explícito,
contratos de lock e RLS, política de perda de cobertura do digest e
recuperações antes de habilitar. Limite 100 provisório, falha fechada
sem truncar; fila pode bloquear em falhas persistentes, tratamento em
12.6.7. Nove testes novos preparados, não executados. Sem deploy.

## 12.6.6 — rate limit persistente (lote inicial)
Migration 047: buckets fixos UTC, serializados por lock da linha do canal,
reserva atômica de todos os limites ou nenhum. Email 20/min e 200/dia;
Telegram 60/min e 3000/dia; urgentes por destinatário email 10/h,
Telegram 30/h; digest adicional 5/min, 50/dia e 2/dia por destinatário.
Desafios 3/h por conta, 3/h por HMAC do destino, 20/h global por canal;
confirmação email 20/10min por conta além dos 5 erros por desafio.
Valores internos provisórios, não limites oficiais dos provedores.
Janelas fixas permitem rajada na virada; digest tem teto próprio mas
não reserva matematicamente capacidade urgente contra desafios/outros
envios. Quotas contam reservas, inclusive falhas/abortos; não reembolsar
tentativa externa ambígua. Denial local desfaz incremento do claim
com lease válido e adia job, sem chamar provedor. 429 do worker grava
pausa compartilhada monotônica por canal (email/digest compartilham).
Não limita chamadas getMe/getUpdates, nem coordena outras instalações.
Funções SECURITY DEFINER com search_path fixo, wrappers específicos
por canal, sem grants diretos de buckets. Roles continuam NOLOGIN.
Enrollment limiter disponível por injeção opcional para preservar
laboratórios; HTTP futuro deve obrigar uso e autenticação. Renovação
atualmente reserva após gravar prova, portanto uma recusa pode deixar
prova não enviada até expirar; corrigir antes de endpoint. Confirmação
Telegram continua limitada por prova/recibos, falta orçamento por chat
e pausa 429 no enrollment. Retenção dos buckets na 12.6.7.
Três testes unitários e rehearsal SQL novos, não executados. Sem deploy.

## 12.6.7 — manutenção e retenção (lote inicial)
Migration 048 e função SECURITY DEFINER allowlist de 10 etapas. Um lote
de até 100 por etapa por ciclo de 60s, SKIP LOCKED, advisory xact lock
exclusivo de retenção, clock do banco, sem SQL dinâmico. Sweeps existentes
executados primeiro; contadores somente. Commits independentes, sem
I/O de provedores. Expira inbox pendente capturada há mais de 10min
(inclusive poison/future rows); isso pode implicar perda de notificação,
não afirmar cobertura completa do digest após gaps. Buckets após
expires_at (janela + 2 dias), recibos Telegram após 30 dias, provas
consumidas após 30 dias, marcadores de recorrência após 30 dias.
Prova pendente expirada preservada para renew. Ledger de incidentes
resolvidos há mais de 7 dias somente quando cursor e runs pendentes
não precisam deles; preferências bloqueadas, sem apagar abertos.
Snapshots terminais após 30 dias; metadados de filas/inbox/digest após
90 dias com guardas de dependência. Outbox e inbox de incidente aberto
preservados inclusive abertura aceita para futura recuperação. Digest
identity preservada se cursor não avançou. Não apagar destinatários,
audit_logs, monitoring_events, métricas, chaves ou pausas de provedor.
Retenção limitada, não garantia de tamanho máximo em disco. Os FKs
RESTRICT ainda podem bloquear exclusão de equipamento/interface e
decommission purge (inclusive incidentes abertos); precisa contrato
explícito de lifecycle antes de deploy, não usar CASCADE indiscriminado.
Não remover recibos necessários ao replay antigo fora da janela assumida;
revisar política de Telegram antes de deploy. Permissão EXECUTE só para
maintenance, roles NOLOGIN. Quatro testes unitários novos e rehearsal
SQL de buckets/recibos/ACL adicionados; ainda faltam fixtures de ledger,
snapshots, jobs ativos, concorrência e decommission. Não executados.
Sem implantação, sem alteração da retenção de telemetria existente.

## 12.6.8 — systemd e observabilidade (preparação)
Seis units individuais em deploy/notifications, sysusers candidato,
.env.example sem segredos e flag 0, diretório de código separado
/opt/mikrotik-manager/notification-runtime (planejado, root-owned,
não gravável pelas contas de serviço). LoadCredential por modo.
Publisher/manutenção sem credenciais, PrivateNetwork e AF_UNIX.
Demais serviços precisam HTTPS e DNS; restrição de famílias não é
allowlist de destinos. Sem capacidades Linux, ProtectSystem=strict,
ProtectHome, no core dumps, TasksMax 32, MemoryMax 128 MiB (digest 256),
CPUQuota 25% (digest 50%), valores iniciais a medir na VPS.
Restart on-failure 10s, 5 starts/300s, 60s de stop, status 78 não reinicia.
SIGTERM/SIGINT abortam supervisor entre ciclos; entrega em voo termina
dentro dos deadlines existentes ou systemd encerra após timeout.
Sem garantia de exatamente uma vez externa após kill.
Entrypoint valida identidade Linux, configuração e socket/role SQL.
Gates: flag 0, ConditionPathExists runtime-reviewed e REVIEWED_MODES
vazio no código. Mesmo flag 1 não conecta ou lê credenciais. Não criar
marker nem habilitar units nesta fase. Bloqueio deliberado enquanto
escopo/ACL/contratos de lifecycle não homologados.
Logs JSON no journald: estados relevantes, resumo de ciclos a cada 60s,
contadores de manutenção/poll/scheduler permitidos; nenhum erro bruto,
ID, destino, token ou payload. Sem endpoint HTTP ou arquivo de estado.
Não é health check de ponta a ponta: processo ativo não garante entrega.
Backlog/idade/leases/pausas e métricas de cobertura ainda precisam
consulta segura e alertas; configurar retenção journald no rollout,
sem alterar journald global nesta fase. Sete testes unitários novos,
não executados. Validar units via systemd-analyze verify na VPS
descartável, além de testes reais de start/stop/restart e peer.
Nenhum serviço instalado, nenhuma conta criada, sem deploy.

## 12.6.9 — primeira rodada de regressão e recuperação
Roteiro deploy/notifications/test-workers-regression.sh: checkout limpo,
branch de trabalho, sem .env, root, postgres:16 já disponível, flock.
Agrupa testes notifications, npm test, harness PostgreSQL 001–048,
peer real para seis identidades somente dentro do container, negação
entre roles, TCP e banco alheio. Fixture comprometida no banco
descartável, nova sessão confirma inbox persistente, pausa email/digest
compartilhada e reclaim Telegram com token anterior rejeitado.
Simulação de lease expirado; não é morte real de worker nem restart
real de PostgreSQL. Teste de unit por systemd-analyze verify em cópia
temporária sem LoadCredential e com caminhos substituídos; não instala
units nem verifica acesso real aos arquivos. Logs privados /tmp.
Sem envio Telegram/Brevo, sem mudanças no host operacional.
Rodada inicial não aprova 12.6.9 integralmente: ainda faltam contratos
operacionais de scope, locks/grants, lifecycle, cobertura e restart real
com processos ativos em ambiente isolado. REVIEWED_MODES vazio.
Resultados dependem da execução pelo operador; não executados aqui.

### Primeira execução da regressão (7effdde)
Operador reportou 227 testes de notifications: 226 aprovados, 1 falha,
zero skips, 8,215s. Falha em workerComposition: chave fictícia inválida
foi validada pelo cliente Brevo antes da verificação do escopo.
Corrigida ordem de validação para Telegram, email e digest; teste
adicional verifica que fábrica de provedor não é chamada sem escopo.
Não relaxar validação de credenciais. API completa, PostgreSQL e
systemd ainda não executados nesta rodada (fail-fast). Nenhum serviço
operacional iniciado. Correção aguarda nova execução agrupada.

### Segunda execução — regressão agrupada aprovada (a98c674)
Operador reportou 228/228 testes de notificações aprovados, zero falhas
e skips, 6,085s. API: 930 testes, 922 aprovados, 8 skips condicionais,
zero falhas, 39,029s. Harness PostgreSQL 001–048 concluído, incluindo
ACL, autenticação peer das seis roles, rate limit, retenção e recuperação
entre sessões. Marcadores finais MKM_NOTIFICATION_SESSION_RECOVERY_OK,
MKM_STAGE_11_DATABASE_SECURITY_OK e MKM_STAGE12_6_REGRESSION_OK.
systemd-analyze verify das cópias temporárias passou. Tempo total 1m42s.
Logs do operador: /tmp/mkm-notification-regression.cKll9Q.
Aprovação restrita ao roteiro executado: não constitui aprovação de
restart real dos seis processos, entrega integrada, ACL completas de
publisher/poll/digest, escopo de equipamentos ou lifecycle. Não somar
228 aos 930, pois a suíte API inclui notifications. Nenhum deploy.
Próximo lote: completar contratos operacionais e testes de integração
com transporte simulado, processos reais e banco descartável; medir
recuperação após interrupção e evitar reenvio ambíguo de email.
REVIEWED_MODES permanece vazio até homologação e revisão de rollout.

## 12.6.10A — autorização explícita de equipamentos
Migration 049 cria relação destinatário/equipamento vazia por padrão.
Não herdar acesso global do inventário compartilhado. Funções estreitas
SECURITY DEFINER, sem leitura de credenciais, verificam destinatário
ativo/verificado/habilitado, usuário ativo, monitoramento habilitado,
equipamento existente e ausência de descomissionamento. Fanout exige
concessão e verificação anteriores à captura. Sem concessão retroativa.
Resolver JS preparado, não registrado no entrypoint de produção.
Digest retorna historyComplete=false deliberadamente: lista atual não
prova cobertura histórica. Faltam trilha de alterações de escopo,
revogação/reativação atômica, locks de publicação e prova, isolamento
por canal das funções de autorização e contrato de purge dos FKs.
A função de autorização retorna apenas booleano mas aceita qualquer ID;
revisar restrição por canal antes de liberar LOGIN. Nenhum endpoint de
concessão, nenhuma autorização real criada. Três testes unitários e
um roteiro SQL adicionados ao harness; execução pendente.
REVIEWED_MODES permanece vazio. Homologação operacional ainda não concluída.

## 12.6.10B — contratos de menor privilégio (primeiro lote)
Migration 050: wrappers de autorização por canal, locks estreitos de
recipient/user/event/settings sem UPDATE direto, confirmação Telegram
com hash e auditoria em transação, inserção de intenção condicionada
a inbox pendente recente, escopo na captura, estado e opt-in urgente.
SQL fixo, SECURITY DEFINER com search_path pg_catalog. Publisher
continua autoridade confiável da política: função de insert não
reimplementa cooldown/severidade/evidência. Não expor via HTTP.
Polling composto usa contratos novos; fluxo legado de laboratório
continua disponível. Escopo JS aceita modo fixo; entrypoint ainda não
ligado. Publisher e digest têm adaptador de locks/inserção preparado,
mas callers ainda precisam ser migrados; não conceder UPDATE genérico.
Faltam contratos estreitos de ledger, cursor/snapshot, ack da inbox,
revogação e cobertura histórica, escopo do digest restrito a email,
revisão de concorrência e fixtures positivas sob roles. Comparação
de hash SQL não promete tempo constante; poller precisa validar chat
antes de chamar confirm, não é API pública. Não afirmar permissões
definitivas concluídas. Três testes JS e roteiro SQL ACL/negação
adicionados, não executados. REVIEWED_MODES vazio, sem deploy.

## 12.6.10C — compatibilidade com descomissionamento (lote inicial)
Migration 051: trigger no enqueue gerenciado cancela outbox ativa,
expira inbox, remove escopos, ledger e marcadores do equipamento.
Cancela digest inteiro afetado (inclusive misto), sem tentar reconstruir
relatório parcial. Arquivamento preserva eventos e entregas terminais.
BEFORE DELETE de inventário limpa explicitamente referências restritivas
antes do cascade existente; purge apaga outbox/inbox e snapshots terminais
que contêm equipamento, preserva contagens na auditoria e identidade dos
resumos. Não altera guard de exclusão gerenciada nem grants da API.
Funções sem EXECUTE para workers/API, search_path fixo. Captura nova
para equipamento com registro de descomissionamento é suprimida.
Limpeza e operação original são atômicas; falha reverte ambas.
Decisões: cancelar relatório misto é conservador e pode omitir outros
equipamentos naquele dia; não apagar destinatários ou preferências.
Histórico de entrega de equipamento purgado não é preservado individualmente,
somente auditoria agregada (purge significa apagar telemetria).
Envio já em voo não pode ser desfeito. Locks podem concorrer com
publisher/materializer/monitor, precisam teste concorrente; advisory
global do publisher não resolve todos os races. Limpeza não é em lotes
e pode exceder timeout em inventário grande, dimensionar antes de rollout.
Exclusão isolada de interfaces, reativação, desativação de usuário,
cobertura histórica de digest e contratos restantes de B ainda pendentes.
Teste SQL preparado de cleanup interno, exclusão comum, preservação
de outro equipamento e ACL; não é teste completo de purge gerenciado.
Precisa fixture real de enqueue/archive/purge, rollback sob API,
concorrência e snapshots mistos antes de aprovação.
REVIEWED_MODES vazio. Nenhum comando em produção, testes não executados.

## 12.6.10D/E — integração de contratos (lote 1)
Migration 052 e grants estreitos: seleção/ACK da inbox, lock de prefs,
ledger e cursor de digest. Publisher composto passa contratos aos
serviços existentes; agendador usa operação atômica no banco.
Materializer usa locks restritos mas cobertura permanece false;
não conceder escrita de snapshot nem leitura de ledger até contrato
de cobertura. Funções e grants ainda precisam testes reais positivos.
Não afirmar laboratório completo nem restart real. REVIEWED_MODES vazio.

## 12.6.10D/E — simuladores e guardas de cobertura (lote 2)
Simuladores em tests/notifications/helpers usam clientes reais com fetch
injetado, sem rede, aceitação, 429, resposta inválida, perda de ACK após
aceitação e replay de polling. Cinco testes unitários preparados.
Migration 053 registra época de captura e alterações de escopo; consulta
de condições necessárias para cobertura (não atestação suficiente).
Não promover historyComplete=true: ainda faltam trilha de opt-in,
mudanças de estado do monitor/usuário, lacunas de política/publicação,
eventos anteriores ao início da janela e retenção dos novos registros.
Sem grants da consulta para workers até revisão do contrato. Teste SQL
negativo preparado; não executado. Não há orquestrador multiprocesso
neste lote. Nenhum envio real, nenhuma mudança na VPS. REVIEWED_MODES vazio.

## 12.6.10D/E — orquestrador multiprocesso (lote 3)
Harness opt-in MKM_NOTIFICATION_PROCESS_LAB=1, no mesmo container
descartável network none/peer já preparado pelo harness de ACL.
Copia Node e dependências existentes (compatibilidade libc a confirmar),
seis processos sob identidades Linux distintas, socket interno e
simuladores de transporte. Fixture sintética, alerta equipamento
indisponível, dois ACKs, agenda digest pendente, receipt Telegram,
SIGKILL/restart do poller e SIGTERM de todos. Amostra ps e contadores
CPU/RSS na saída, logs privados. Container removido pelo trap existente.
Não usa entrypoint de produção nem instala services, não exige tokens.
Não é homologação completa: digest permanece pendente por cobertura,
sem teste de envio do digest, sem restart PostgreSQL, sem carga 100,
sem kill durante envio, sem confirmação Telegram válida. Smoke script
ainda não executado, pode falhar por dependências/ACL/migrations.
O modo normal do harness preserva teste anterior entre sessões.
REVIEWED_MODES vazio. Próxima rodada: validar conjunto e ampliar casos.

## 12.6.10D/E — crash de entrega e tempestade (lote 4)
Orquestrador verifica PID corrente e prontidão; poller reiniciado com
PID diferente. Telegram simulado registra aceitação, bloqueia antes
do ACK, recebe SIGKILL, lease expirado por SQL apenas no container,
novo processo recupera e confirma. Duas aceitações externas para a
mesma recuperação são esperadas: at-least-once, não exatamente uma vez.
Carga de 100 equipamentos, 200 intenções para um destinatário por
canal, espera publicação e entrega ou adiamento persistente sem
consumo de tentativa. Não pressupor 100 envios imediatos nem contagem
fixa através de fronteiras UTC. Ainda não executado. Digest continua
sem cobertura suficiente; teste de entrega ambígua email, restart
real PostgreSQL/systemd e revogação concorrente pendentes. Roteiro
pode exigir correções de ACL/fixtures/compatibilidade de Node.
Nenhuma alteração em produção; REVIEWED_MODES vazio.

## 12.6.10D/E — resultado ambíguo e revogação (lote 5)
Email urgente e digest: resultado UNKNOWN_OUTCOME/TRANSPORT_TIMEOUT
termina em dead, sem retry automático. Lease expirado de email não
é reclamado; manutenção reconcilia como dead (expired se prazo final
passou), com código UNKNOWN_OUTCOME. Telegram conserva at-least-once.
Tradeoff: falha antes do envio também pode deixar email sem entrega,
pois não há prova persistida do início da chamada ao provedor.
Não é garantia de exatamente uma vez. Grants manutenção para código.
Migration 054: revogação via DELETE cancela filas/leases e digest
afetado, remove ledger/recorrência e audita. UPDATE de vínculo proibido.
Regrant não ressuscita job cancelado. Ainda falta serializar revogação
com publicação concorrente e testar envio em voo; não há endpoint de
gestão de escopo. Três testes JS de estrutura SQL e fixture PostgreSQL
de revogação; não executados. Digest coverage e laboratório pendentes.
REVIEWED_MODES vazio, sem deploy.

## 12.6.10D/E — reinicialização real PostgreSQL (lote 6)
Modo process lab usa PID 1 independente do postmaster no container
network none --rm; entrypoint original inicializa PGDATA. pg_ctl fast
stop/start como postgres exclusivamente dentro desse container.
Pausa persistente dos canais, snapshot de filas, recibos, digest e
buckets, transação não confirmada com pg_sleep, oito segundos de
indisponibilidade, valida novo pg_postmaster_start_time, rollback e
estado durável. Exige mesmos PIDs dos seis workers e novo ciclo bem
sucedido de cada um após restart. Handler de erro de socket ocioso no
pool do laboratório evita crash por evento não tratado. Logs sem erro
bruto. É shutdown fast controlado, não crash/power loss; não reinicia
container nem host. Não comprova entrega nova pós-restart (pausas
persistentes intencionais); prova retomada dos ciclos e persistência.
Não executado: compatibilidade Node/libc, migrations 049–054, ACL,
cobertura Digest e demais cenários seguem pendentes. REVIEWED_MODES
vazio. Sem deploy ou alteração em produção.

## 12.6.10D/E — sondas operacionais systemd (lote 7)
Roteiro opt-in MKM_NOTIFICATION_SYSTEMD_PROBE=1 na regressão.
Cria seis units transitórias de nomes aleatórios com DynamicUser,
PrivateNetwork e somente AF_UNIX; executa sonda JS sintética,
não o worker operacional. Copia subset de hardening, limites,
UnsetEnvironment e política restart das units reais. Credenciais
sintéticas via LoadCredential; verifica uid não root, CapEff zero,
NoNewPrivs, ausência de variáveis sensíveis, leitura das credenciais,
SIGTERM, recursos do cgroup e exit 78 sem restart. Limpa units e
arquivos temporários, preserva logs. Não instala contas ou units
persistentes, não toca PostgreSQL, não cria marker de produção.
Corrige quoting da busca de ciclos pós-restart no harness Docker.
Sonda não prova execução das units reais com peer/credenciais reais,
nem restart após falha transitória, nem entrega integrada systemd.
Não executado, requer PID 1 systemd e suporte aos namespaces/cgroups.
REVIEWED_MODES vazio. Cobertura Digest, concorrência, regressão e
validação operacional integral ainda pendentes.

## 12.6.10D/E — invalidação de cobertura do Digest (lote 8)
Migration 055 registra última alteração relevante por destinatário
(email): estado/identidade do contato, preferências do digest,
ativação do usuário e do monitoramento. Cursor rotineiro não invalida.
Inicializa lacuna para destinatários existentes. Diagnóstico distingue
capture_or_scope_gap, state_gap, unaccounted_event e candidate_only.
Conservador: evento sem ledger mesmo se inelegível bloqueia candidato;
não equivale a prova de observações contínuas. Não expor como
historyComplete=true. Ainda faltam evidência por evento/decisão,
continuidade de coleta e materialização autorizada, testes de
concorrência e política de retenção dos registros de escopo.
Corrige fixtures de monitoring_settings habilitado com credenciais
sintéticas exigidas pela migration 003. Nenhuma credencial real.
Teste SQL preparado, não executado. REVIEWED_MODES vazio.

## 12.6.10D/E — contratos integrados de materialização e revogação (lote 9)
Migration 056: lock de destinatário antes de inserir/remover escopo,
grant timestamp do servidor, serialização com publisher/digest que
já detêm lock de destinatário. Revalidação de scope na intenção/ledger.
Contratos de leitura do run pendente, projeção limitada e finalize;
sem UPDATE direto de snapshot nem SELECT de ledger. Integra materializer
e adapter com recordedHistoryComplete separado de historyComplete.
Resumo NÃO vazio de eventos registrados, somente quando todos os
guardas existentes passam. Rótulo explícito de cobertura limitada;
não prova observação contínua. Resumo vazio segue bloqueado. Não
trata supressões legítimas como cobertura: ainda pode bloquear relatório.
Finalize valida forma, escopo, janela, mas confia no worker para
agregação; não atesta conteúdo byte a byte nem todos os races de
estado/captura. Falhas de lock revertem transação; não garante cancelar
envio externo já iniciado. Testes negativos ACL e três unitários
preparados; faltam fixture positiva sob role, teste concorrente real,
decisões de supressão duráveis, cobertura de observações e validação
de todas migrations/contratos. Não declarar quatro frentes concluídas.
REVIEWED_MODES vazio; sem produção ou execução na VPS.

## 12.6.10F — preparação da regressão agrupada
Roteiro consolidado acumula resultados independentes de notificações,
API, PostgreSQL normal, laboratório de processos opt-in e systemd
estático/transitório opt-in. Containers separados preservam o teste
entre sessões anterior. Falha de uma frente não impede as outras;
resultado final não fica verde se alguma falhar. Fixture positiva de
materialização sob role digest, projeção autorizada, rejeição de
equipamento estranho e cancelamento após revogação; timestamps
sintéticos retrodatados exclusivamente em transação descartável.
Não é teste de coleta contínua, nem concorrência real de sessões,
nem prova de agregação correta de todos os campos do snapshot.
Revisão parcial dos contratos 049–056 e harness: ainda exige execução
real; não houve validação local de migrations, ACL ou scripts.
REVIEWED_MODES vazio; produção não autorizada. Não considerar
regressão aprovada até obter marcadores e logs reais.

## 12.6.10F — primeira regressão e correção do runtime nativo
Homologação na VPS, commit a452703: notificações 245/245;
API 939 aprovados, 8 skips condicionais, 0 falhas;
PostgreSQL normal PASS (incluindo migrations 049–056);
systemd estático e sondas transitórias PASS. PROCESS_LAB falhou
127 antes de iniciar os workers: libatomic.so.1 ausente na imagem.
Tempo total 3m03s, cinco de seis grupos aprovados.
Correção: identificar libatomic.so.1 pelo ldd do Node do host,
copiar somente se ausente para diretório privado do container,
LD_LIBRARY_PATH exclusivamente nos processos Node. Verificar ldd,
versão e carregamento de pg antes de semear/iniciar workers.
Não substituir libc/loader, não instalar pacotes no host ou imagem,
não abrir rede. Compatibilidade ABI ainda depende da imagem local.
Reexecutar apenas PROCESS_LAB; resultados anteriores permanecem
registrados para a revisão a452703. Correção ainda não executada.
REVIEWED_MODES vazio, nenhuma ativação de produção.

## 12.6.10F — segunda homologação: laboratório multiprocesso aprovado
Evidência: saída da VPS fornecida em 28/12/2026, revisão c3da714,
execução isolada de MKM_NOTIFICATION_PROCESS_LAB=1, duração 2m18s.
Correção libatomic validada: ldd sem dependências ausentes, Node
v26.13.1, carregamento pg, fixture e seis processos peer operacionais.
Migrations 001–056 e ACL repetidas no container; inclusive fixture
positiva de materialização SQL e isolamento peer de seis roles.

Marcadores obtidos:
- MKM_NOTIFICATION_CRASH_RECLAIM_OK
- MKM_NOTIFICATION_STORM_DEFERRED_OK
- MKM_NOTIFICATION_POSTGRES_RESTART_OK
- MKM_NOTIFICATION_PROCESS_SMOKE_OK
- MKM_NOTIFICATION_PROCESS_LAB_OK

Carga: 100 equipamentos adicionais, 200 intenções novas, 4 anteriores.
Email 10 delivered + 92 queued; Telegram 29 delivered + 73 queued.
Total 204: 39 delivered, 165 queued, nenhum registro faltante na
amostra. O teste confirma adiamento persistente, não entrega eventual
de todas as mensagens. Aceitação duplicada Telegram no crash é
esperada; não há garantia exatamente uma vez.
Restart real controlado do postmaster: parada/início, mesmos PIDs,
rollback de transação aberta, estado persistido e ciclos retomados.
Provedores pausados nesse trecho: não comprova nova entrega após restart.

Resultado acumulado de duas rodadas: seis grupos aprovados
(NOTIFICATIONS/API/POSTGRES/SYSTEMD/SYSTEMD_RUNTIME em a452703;
PROCESS_LAB em c3da714). Não houve execução consolidada única verde
no mesmo commit; alteração c3da714 restrita ao harness e documentação.
Não somar 245 testes de notificações aos 939 aprovados da API.
Medições CPU/RSS ainda não analisadas; logs locais
/tmp/mkm-notify-process-lab.F44bcw. Nenhuma afirmação de capacidade
de produção a partir desta carga.

Pendências antes de implantação: concorrência real de revogação,
entrega integrada de Digest não vazio com janela elegível (fixture
SQL positiva não equivale a envio), lacunas de observação e decisões
de supressão, operação das units definitivas com peer e credenciais,
casos email ambíguo no laboratório real. Sondas systemd são sintéticas.
REVIEWED_MODES permanece vazio. Não aplicar migrations na produção,
não habilitar captura ou serviços, não realizar merge automaticamente.
A etapa de regressão dos cenários implementados está aprovada;
a autorização de produção permanece separada.

## 12.6.10F — encerramento funcional complementar
Modo opt-in MKM_NOTIFICATION_FUNCTIONAL_LAB=1 junto ao PROCESS_LAB=1:
usa mesmo container/peer/runtime homologado; não repete tempestade
ou restart. Fixture histórica sintética já validada em SQL, agora
com destino criptografado pela vault de teste e execução real do
materializer, delivery adapter, limitador e Brevo simulado. Verifica
snapshot não vazio, cobertura explicitamente limitada e ACK.
Email aceito com resposta perdida: exige dead/UNKNOWN_OUTCOME e
uma tentativa, uma aceitação simulada. Revogação concorrente:
sessão real publisher mantém lock do destinatário, sessão DBA
DELETE espera (pg_blocking_pids), cancela job e regrant não o revive.
Não é corrida com publisher completo em andamento ou envio em voo.
Não prova observação contínua, não habilita resumo vazio, não prova
entrega real do provedor. Fixtures retrodatadas apenas no container.
Roteiro ainda não executado; não declarar encerramento aprovado.
Units definitivas e políticas de supressão/continuidade continuam
bloqueios de implantação. REVIEWED_MODES vazio.

## 12.6.10F — homologação complementar aprovada e transição para 12.7
Evidência: saída da VPS fornecida pelo usuário, revisão fcdcef0,
MKM_NOTIFICATION_PROCESS_LAB=1 e MKM_NOTIFICATION_FUNCTIONAL_LAB=1,
duração 1m21s. Migrations 001–056, ACL e peer isolation novamente
aprovados; runtime Node v26.13.1 e libatomic isolada operacionais.

Marcadores confirmados:
- MKM_NOTIFICATION_DIGEST_DELIVERY_OK
- MKM_NOTIFICATION_EMAIL_AMBIGUITY_OK
- MKM_NOTIFICATION_CONCURRENT_SCOPE_REVOCATION_OK
- MKM_NOTIFICATION_FUNCTIONAL_LAB_OK
- MKM_NOTIFICATION_PROCESS_LAB_OK

Digest: materialização de snapshot não vazio de janela sintética
elegível, vault, limitador, entrega Brevo simulado e ACK persistente.
Email: aceitação simulada seguida de perda de resposta, estado dead,
UNKNOWN_OUTCOME, uma tentativa/aceitação observada. Revogação:
duas sessões reais, espera pelo lock de destinatário do publisher,
cancelamento de job e ausência de ressurreição após regrant.
Não confundir com corrida de publicação inteira ou envio em voo.

Resultados acumulados das rodadas: 245 testes de notificações,
939 testes gerais aprovados e 8 skips condicionais (a452703);
PostgreSQL/ACL, sondas systemd, laboratório carga/restart (c3da714)
e laboratório funcional (fcdcef0) aprovados. Não houve uma única
regressão completa no mesmo commit; alterações após a452703 são
de laboratório/documentação. Encerramento funcional dos cenários
delimitados da 12.6 aprovado para iniciar desenvolvimento 12.7,
não autorização de implantação.
Limitações transferidas como critérios de 12.8/12.9: integração das
units definitivas com identidades peer/credenciais, entrega com
provedores reais no runtime final, cobertura de coleta contínua e
supressões legítimas (resumos vazios continuam bloqueados), corrida
com envio externo já iniciado, análise CPU/RSS, recuperação de
falhas ambíguas de email antes da aceitação. Sem garantia exactly-once.
REVIEWED_MODES permanece vazio; não habilitar captura, aplicar
migrations em produção ou fazer merge automaticamente.
