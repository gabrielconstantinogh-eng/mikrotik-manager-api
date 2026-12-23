# Etapa 12 — Notification Engine e monitoramento proativo

Status: fundação em desenvolvimento; não implantado. Base: 151e49e023162b290477af7a5a342366edb3ab42; release operacional anterior a9782b2, migrations 001–038.

## Evidências da revisão inicial

- monitoring/routes/monitoringRoutes.js: GET /monitoring/events e /monitoring/equipments/:id/links; autenticação existente. Não usar paginação HTTP como fila confiável de eventos.
- monitoring/events/monitoringEventReadService.js: oito tipos de incidente; severidades info/warning/critical; resolução por resolved_at. Confirmar semântica de resolução no escritor antes de publicar recuperação.
- monitoring/events/monitoringEventReadRepository.js: monitoring_events, projeção explícita de details, exclusão de arquivados/isolando no feed global. Não emitir alertas para equipamentos fora do ciclo operacional.
- monitoring/configuration/monitoringConfigService.js: classificação wan_primary/wan_secondary, alerts_enabled, lock compartilhado e reset de estado pendente ao modificar classificação/alerta.
- monitoring/network/linkDiscoveryService.js: identifica rotas default por gateway/interface, escolhe rota ativa preferida sem restringir tabela main; pathVerified sempre false. Não equivale a prova de caminho nem de rota efetiva de tráfego de clientes.
- monitoring/network/linkProbeService.js: dois destinos, três pacotes cada, interface e endereço de origem; falha de execução de uma sonda produz unknown, não offline.
- monitoring/collectors/linkCollector.js: internetStatus depende de pathVerified; persistência atual de métricas diagnósticas não inclui evidência de caminho.
- monitoring/read/monitoringReadService.js: path_verified false e internet_status unknown; frescor e consistência de seis pacotes verificados. Preservar até homologação de isolamento.
- docs/monitoring-throughput.md: disponibilidade compartilha worker/lock; alvo de 10 s não é garantia. Não alterar cadência global para obter alertas.

## Contrato de evidência (proposta)

Distinguir estado de gerenciamento, estado físico/lógico, resultado de sonda, disponibilidade de internet por caminho comprovado e saída default observada. Uma falha REST/TLS/auth não prova falta de energia nem perda de internet. Observação ausente, antiga, fora de ordem ou ambígua é unknown; nunca recuperar um incidente somente por ausência de dados. Interface desabilitada administrativamente não equivale a falha de provedor. Não anunciar failover/failback sem evidência recente de mudança de saída e conectividade da alternativa. Rota default main não demonstra tráfego de toda LAN sob policy routing, ECMP ou VRF. Limitar inicialmente a topologia IPv4 simples explicitamente suportada; demais casos desconhecidos. Não modificar roteamento do cliente automaticamente.

## Política inicial proposta

Offline 30 s, WAN 60 s, recuperação 60 s, cooldown 30 min; lembrete opcional de 60 min (preferência observada no protótipo; confirmar como configuração, não disparar por padrão). Contar observações distintas recentes, não ticks de processamento; respeitar confirmação existente, sem somar atrasos inadvertidamente. Correlacionar cascatas por equipamento e saúde do coletor. Suprimir eventos derivados quando equipamento inacessível; preservar histórico. Agravamento e recuperação real não bloqueados pelo cooldown. Silenciamento com expiração, auditoria e escopo.

## Arquitetura e entrega

1. Auditar escritor de incidentes, schema, retenção, transporte REST e permissões; preparar matriz de evidências e laboratório.
2. Implementar classificação WAN conservadora e teste físico de isolamento; não habilitar path_verified em produção sem evidência.
3. Outbox transacional no PostgreSQL para transições confirmadas, chaves idempotentes por evento/transição/canal/destinatário, fila com leases e retries limitados; expiração e reconciliação de backlog. Entrega externa exatamente uma vez não garantida.
4. Workers Telegram (long polling, chats vinculados) e e-mail (SMTP autenticado, TLS), segredos com chave dedicada e projeção sem segredos. Sem comandos administrativos de roteadores via bot.
5. Controle restrito start/stop/restart e estado persistente, heartbeat, auditoria, privilégios mínimos; sem shell root arbitrário. Falha de canal não bloqueia monitoramento. VPS totalmente indisponível exige monitor externo para aviso.
6. Electron: Notificações, regras, canais, histórico; Minha VPS e central de incidentes. Usar dev:primary apenas após promoção autorizada.
7. Regressão descartável sem .env operacional, simulador e laboratório físico; backup e revisão de ACLs antes de promover.

## Aceitação WAN

- interface UP com provedor indisponível; sonda não pode escapar por outra WAN;
- perda de link primário com secundário funcional; retorno de primário; link secundário indisponível em standby;
- duas WANs com gateway igual, rotas recursivas, rotas em tabelas distintas, ECMP, troca durante coleta, resultado parcial/malformado, observação antiga;
- perda de túnel de gestão: WAN desconhecida; coletor parado: sem tempestade de offline;
- nenhuma alteração de rota ou credencial real; fixtures exclusivamente fictícias.

Pendências desta revisão: localizar escritor de incidentes e migrations, examinar transporte e testes existentes; não houve execução de testes nem alteração de runtime. Esta documentação não é homologação ou instrução de implantação.

## Subetapa 12.2 — Diagnóstico independente de gerenciamento (22/12/2026)

O roadmap permanece dentro da **Etapa 12 (Notification Engine e monitoramento proativo)**. A atual implementação é o fechamento técnico da **12.2 (evidências WAN e continuidade de gerenciamento)**; **12.3** começa com outbox transacional, idempotência, anti-spam e processamento assíncrono de mensagens. Telegram e SMTP seguem em subetapas posteriores. Não classificar a análise de WireGuard/REST como Etapa 13.

Foram adicionados `src/modules/monitoring/engine/managementPathDiagnosis.js` e `availabilityDiagnosticAdapter.js`, ambos puros e experimentais, sem importação no scheduler operacional, sem DDL, rede ou notificações. A avaliação separa:
- REST: `reachable`, `unreachable`, `transport_error`, `auth_error`, `tls_error`, `api_error`, `unknown`. O erro `CONNECTION_ERROR` indica apenas destino REST não alcançado; **não equivale a falha de operadora ou de WireGuard**. Falha de socket/broker é identificada separadamente.
- Túnel: `reachable`, `unreachable` ou `unknown`, usando somente uma observação recente explicitamente proveniente de `independent_authenticated_tunnel_probe`. Idade de handshake, keepalive e bytes provenientes do RouterOS REST (ou de uma leitura pontual do hub) não são provas de disponibilidade do túnel naquele momento. Sem probe independente, permanecer `unknown`.
- WAN: estado proveniente unicamente de `classifyWanSnapshot`, que exige rota/escopo comprovados, observações recentes e evidência real `pathVerified=true`. Como essa comprovação ainda não existe no perfil de laboratório, a camada WAN segue `unknown` neste diagnóstico.

Estados desconhecidos, observações antigas/futuras, resultados contraditórios e erros locais não podem abrir ou recuperar incidentes WAN. A propriedade `wanFailureInferredFromRest` permanece `false` por contrato. Os módulos usam os erros já existentes do cliente e de `probeAvailability` sem alterar a escrita atual de eventos `equipment_unreachable`, que representa **inacessibilidade pelo monitoramento**, não indisponibilidade da internet. A correlação independente será consumida no futuro pelo Notification Engine para suprimir cascatas sem apagar o histórico. Ela ainda **não** possui sensor autenticado independente na VPS, nem controle de cooldown, outbox ou workers.

Novos testes de classificação, frescor, falha de autenticação/TLS, socket interno, `CONNECTION_ERROR`, evidência independente e adaptador de disponibilidade precisam passar pela regressão agrupada antes de serem considerados homologados. Manter a branch `feature/stage-12-notifications`, sem deploy no runtime e sem alterar `main` ou Electron.

## Homologação agrupada da camada de diagnóstico — 22/12/2026

Revisão: `6825cf8af5d2720a56d806be38a734839c03a4da`, branch `feature/stage-12-notifications`. Repositório descartável na VPS atualizado por fast-forward. Comando `npm test` executado com sucesso em 33,871 segundos: **702 testes no total, 694 aprovados, zero falhas, oito ignorados intencionalmente**. São 30 testes aprovados adicionais frente à regressão anterior (664).

Os testes aprovados incluem `managementPathDiagnosis` e `availabilityDiagnosticAdapter`, com distinção entre erros REST/autenticação/TLS/transporte, evidências independentes do túnel, frescor, ausência de resultados e preservação do estado WAN desconhecido em caso de `CONNECTION_ERROR`. Essa homologação é de código e mocks, **não** de continuidade WireGuard em falha física real, nem de execução dos módulos no scheduler operacional. Não houve alterações de serviço, migrations operacionais ou promoção à `main`. Encerrada a rodada da fundação experimental de 12.2, mantendo sua homologação física completa pendente; início de 12.3 autorizado para desenvolvimento isolado da outbox sem envio externo.

## Fundação da subetapa 12.3 — outbox transacional (22/12/2026)

Após a regressão 694/0 da revisão 6825cf8, começou a fundação da **12.3** somente na branch experimental. A migration `041_notification_outbox_foundation.sql` introduz `notification_outbox` com evento-fonte, ação (`opened`, `resolved`, `occurred`), canal fechado (`telegram`, `email`), ID opaco canônico de destinatário e SHA-256 determinístico de idempotência. O banco impõe unicidade pela chave e pela combinação evento/ação/canal/destinatário. A fila inclui estado `queued`, `leased`, `delivered`, `dead`, `cancelled`, `expired`, contador de até 12 tentativas, janela de expiração, agendamento, lease UUID e timestamp de entrega, sem texto de mensagem, senha, endereço de e-mail, chat ID externo ou dados privados de canal.

A FK do evento-fonte usa `ON DELETE RESTRICT`: evita que a retenção apague silenciosamente uma entrega pendente. Antes de produção, o job de retenção terá de expirar/arquivar intenções e remover as filas elegíveis de forma controlada, especialmente durante descomissionamento de equipamento. Nenhum scheduler, publisher WAN, API ou serviço foi conectado à outbox. O destinatário identificado pelo ID opaco ainda carece de cadastro verificado/vínculo autorizado de canal; NÃO enfileirar pedidos para IDs não vinculados. A idempotência no banco não implica entrega externa exatamente uma vez: a resposta perdida do provedor pode resultar em reenvio após falha de confirmação.

A migration exige 040 anterior e `mkm_primary_owner` em ambiente `mikrotik_manager`, impõe limites de timeout e não concede privilégios ao usuário da API, monitor ou workers; revoga também o acesso público à sequence de IDs. O auxiliar puro `src/modules/notifications/notificationIntent.js` gera chaves estáveis e exclui dados arbitrários de endereço/mensagem. Foram escritos testes unitários e um ensaio de PostgreSQL descartável `tests/notifications/outbox.primary.postgres.sql` para ACL, unicidade, retenção de evento-fonte, estados, lease, expiração e rejeição de informações impróprias; o script `deploy/stable/test-primary-database-security.sh` foi atualizado para incluir a migration 041 apenas na instância Docker sem rede.

**Ainda não homologado:** SQL 041 e novos testes devem ser executados em laboratório descartável, e as permissões/identidades do worker e a estratégia de retries/cooldown precisam de revisão antes de qualquer conexão com o monitoramento. Não aplicar a migration em produção, não habilitar novos alertas, não ativar Telegram/SMTP; manter `pathVerified=false`.

## Subetapa 12.3 — mecanismo de fila e prevenção de alertas em cascata (22/12/2026)

Implementação exclusivamente no GitHub, branch `feature/stage-12-notifications`, sem deploy, sem migrations em produção, sem endpoints, sem novos privilégios e sem integração ao scheduler:

- `notificationPolicy.js`: elegibilidade conservadora. Uma notificação exige destinatário previamente verificado e alertas habilitados, sinais de gerenciamento recentes e suficientes para eventos derivados, `pathVerified=true` para qualidade da WAN e `routeScopeVerified=true` para eventos WAN globais. Sem esses sinais, os eventos de internet/failover **não são enfileirados**. `equipment_unreachable` pode ser enviado como inacessibilidade de gerenciamento, sem afirmar indisponibilidade da operadora. Suprime cascatas de alertas de interface/WAN quando o gerenciamento está desconhecido ou indisponível. Cooldown inicial de 30 minutos por equipamento, tipo de evento, canal e destinatário; eventos de recuperação confirmada e escalonamentos de severidade ignoram o cooldown. Silenciamento válido é respeitado também em recuperação; revisão de UX/política futura pode diferenciar esse comportamento.
- `notificationEnqueueService.js`: é uma integração **experimental e ainda não chamada**. Só admite eventos de banco associados a monitoramento habilitado; lê o status de gerenciamento, exige timestamp da transição de até 5 minutos e verifica se sua ação (abertura, resolução ou evento pontual) coincide com o estado persistido. Exige estar DENTRO de uma transação PostgreSQL já iniciada (guard via SAVEPOINT) para viabilizar gravação atômica com a confirmação do incidente. Serializa verificações concorrentes de cooldown com `pg_advisory_xact_lock`; considera histórico de intenções do mesmo evento/escopo e cria intenção idempotente via `insertIntent` antes do COMMIT pelo chamador. Depende futuramente de cadastro autenticado de destinatários/canais, flags de notificação e revisão do modelo de permissões; os parâmetros `recipientVerified` e `alertsEnabled` ainda não estão conectados a fontes de autorização e **nunca devem ser aceitos de clientes externos**.
- `notificationOutboxRepository.js`: `claimNext` atômico por canal com `FOR UPDATE SKIP LOCKED`, lease UUID de 60 segundos, fence por UUID e prazo de lease na confirmação, até 12 tentativas, retry exponencial de 30 segundos a 1 hora, falha permanente categorizada, expiração e `sweep` limitado a 100 jobs. Resultado externo incerto gera `UNKNOWN_OUTCOME`, preservando a natureza **pelo menos uma vez** da entrega. Não registra exceção textual do provedor. `acknowledge` só aceita token atual antes do vencimento. Não existe execução automática nem consulta da fila pelo runtime.
- `notificationDeliveryWorker.js`: orquestração isolada por canal `telegram` ou `email`, desabilitada por padrão. Exige adaptador explicitamente injetado e marcado como enabled; encerra a espera por resposta do provedor após 30 segundos, antes do lease de 60 segundos. Adaptadores futuros devem respeitar o `AbortSignal`; timeout ou resposta incerta não são contabilizados como sucesso. Nenhum adaptador Telegram, e-mail, credencial ou serviço systemd foi implementado, portanto **nenhuma mensagem é enviada** por este incremento.
- `migrations/041_notification_outbox_foundation.sql`: contratos `queued`, `leased`, `delivered`, `dead`, `cancelled`, `expired`, idempotência e expiração, com revogação explícita de privilégios da API, nenhuma autorização de worker e proteção `ON DELETE RESTRICT` para não descartar entregas com o evento-fonte. Antes da ativação, projetar retenção segura, cadastro de canais e privilégio mínimo do worker, bem como evitar mensagens obsoletas após resolução.
- Testes: novos arquivos `notificationPolicy.test.js`, `notificationEnqueueService.test.js`, `notificationOutboxRepository.test.js`, `notificationDeliveryWorker.test.js`; dois ensaios SQL `outbox.primary.postgres.sql` e `outboxLifecycle.primary.postgres.sql` incluídos no script `deploy/stable/test-primary-database-security.sh` (Docker PostgreSQL 16 SEM REDE, checkout sem `.env`). O lifecycle valida requisição de lease, expiração e nova atribuição com token diferente, rejeição de confirmação obsoleta, marcação de entrega, backoff e expiração. Sintaxe JavaScript checada, mas **nenhuma regressão nova da 12.3 executada na VPS** até a homologação agrupada.

Pontos para a sequência 12.3: revisar isolamento e ACL do processo dedicado, vínculo autenticado e opt-in de canais, persistência de supressões/silenciamentos e auditoria, cancelamento de entrega obsoleta, deduplicação de callbacks e limites de taxa por canal. A regra de recuperação sem cooldown será preservada; não garantir envio externo exatamente uma vez. A etapa de monitoramento WAN só será apta a notificações quando houver prova física por interface, não com base em `CONNECTION_ERROR`.

**Limite da entrega:** código e ensaios preparados; a operação real da fila continua desabilitada e a nova suíte precisa de homologação. Nenhuma mudança na `main`, no Electron, no runtime ou no banco operacional.

## Subetapa 12.3 — Destinatários e canais (fundação da rodada seguinte)

Contexto: após a fundação da outbox e seus testes, a branch `feature/stage-12-notifications` recebeu `migrations/042_notification_recipient_bindings.sql`. Migration **ainda não implantada**; depende da 041 e recusa prosseguir se a outbox possuir linhas pré-existentes, evitando associar entregas antigas a destinatários inventados. Contém:

- `notification_recipients`: vínculo `users.id` ↔ canal `telegram|email`, identidade interna `id`, HMAC de pesquisa, endereço/ID externo **cifrado com AES-256-GCM** e nonce/tag próprios. Estados `pending|verified|revoked`, opt-in `enabled=false` por padrão, timestamps verificáveis. Unicidade por usuário/canal/destino (HMAC), validação por CHECK, sem endereço externo, senha, chat ID ou token em texto claro no banco.
- `notification_recipient_proofs`: hash de desafio de 256 bits e prazo de 10 minutos; no máximo um desafio ativo por vínculo. Há verificador transacional interno de desafio de uso único, mas ainda NÃO há entrega por Telegram/e-mail ou endpoint de confirmação exposto. O registro só poderá virar `verified` depois que o conector futuro entregar o desafio **fora de banda** e comprovar posse de fato. Jamais retornar o desafio por endpoint de cadastro ou ao renderer Electron; a operação de preparação é **interna ao servidor**, fora de rotas públicas.
- `notification_outbox.recipient_id`: coluna derivada do ID numérico opaco `recipient_ref` e FK `ON DELETE RESTRICT` para `notification_recipients`. Como a outbox anterior não foi habilitada, essa extensão é aceita somente se não existem registros na tabela. Depois da migration, não há entrega sem destinatário real (vínculo de banco).
- ACL: `REVOKE` explícito de PUBLIC e da role da API nas duas novas tabelas e na sequência. Os workers não possuem grants, identidade ou serviço systemd. Mesmo havendo funções experimentais no repositório, não é possível usá-las no runtime homologado.

Módulos puros e isolados:

1. `recipientVault.js`: validação estrita de e-mails ASCII e IDs canônicos de chats Telegram, cifragem autenticada com AAD ligando ao usuário/canal, HMAC-SHA256 com **chave dedicada diferente da chave AES**, rejeição de dados adulterados e nenhuma chave embutida. Nenhuma integração com `.env` operacional.
2. `recipientEnrollment.js`: pré-cadastro no contexto da transação do backend, bloqueia usuários inativos, não sobrescreve vínculos duplicados, grava apenas desafio hasheado e oferece projeção de metadados SEM destino/ciphertext/tag/hash. O desafio em texto só é retornado ao **chamador interno futuro** para distribuição pelo canal externo; atualmente não há chamador, logo não há envio.
3. `recipientAuthorization.js`: consulta SQL exigindo usuário ativo e vínculo `verified + enabled`, com lock de leitura, e wrapper para o enfileiramento descartando booleanos de autorização eventualmente fornecidos pelo chamador. Somente este wrapper deverá ser usado por um futuro publicador confiável — nunca expor `enqueueEligibleNotification` diretamente como endpoint.
4. `recipientStateService.js`: habilitar apenas vínculo verificado, desabilitar ou revogar por usuário autenticado, cancelar `queued` e `leased` na mesma transação, registrar auditoria sem dados pessoais. A função requer transação explícita; eventual revogação não retira mensagens já aceitas pelo provedor externo.
5. `notificationOutboxRepository.js`: inserção da intenção e reserva dos jobs agora exigem `notification_recipients` verificado/habilitado e `users.is_active`; isolamento adicional por canal e `FOR UPDATE OF o SKIP LOCKED`.

Testes criados: `recipientVault.test.js`, `recipientEnrollment.test.js`, `recipientAuthorization.test.js`, `recipientStateService.test.js` (23 casos principais, sem contar subcasos), mais `tests/notifications/recipientBindings.primary.postgres.sql`, executável apenas pelo `deploy/stable/test-primary-database-security.sh` em Docker PostgreSQL 16 isolado. A regressão completa e a migration 042 ainda precisam ser homologadas em checkout descartável antes de considerar qualquer implantação.

**Limitações deliberadas:** não existe confirmação por Telegram/email (prova de posse), nem configuração de chave operacional, registro de consentimento por interface, worker ativo, backend HTTP, nem fluxo Electron. Nenhuma notificação foi enviada ou habilitada. A etapa de verificação de contatos precisa de provas assinadas/validadas pelo canal respectivo e proteção contra replay/abuso antes de liberar status `verified`. Não passar flags de isolamento WAN a partir do cliente, nem promover `pathVerified`.

### Fechamento do contrato de prova — 12.3

O módulo `recipientProofService.js` consome internamente um desafio canônico de 32 bytes gerado no pré-cadastro, compara seu SHA-256 em tempo constante, exige proof não consumido, status `pending`, usuário ativo, prazo de até 10 minutos e menos de cinco erros. A leitura bloqueia simultaneamente vínculo e prova (`FOR UPDATE OF r,p`) dentro da mesma transação; erro incrementa tentativa até 5; acerto consome a prova, muda para `verified` e audita sem revelar token. **O registro verificado continua `enabled=false` até o usuário autenticado optar pelo canal**. Exceções e inconsistências devem fazer o chamador reverter a transação. Testes `recipientProofService.test.js` cobrem repetição, expiração durante a confirmação, token malformado, concorrência simulada e conflito de estado.

Esse verificador **não envia** o token, não implementa bot Telegram, link HTTPS de e-mail, autenticação dos callbacks ou permissões de API. Só deve ser conectado depois que o desafio tiver sido entregue ao endereço realmente registrado, nunca devolvido ao frontend como resposta do cadastro. Quando o provedor devolver uma resposta, será necessário testar assinatura/origem da atualização, replay, rate limiting, expiração, cancelamentos e isolamento entre contas. Não marcar essa etapa como canal operacional finalizado.

O teste de PostgreSQL descartável agora executa em sequência: migrations 039, 040, 041, 042, ACL da outbox, ciclo de lease/retry, ACL e constraints dos destinatários. **Nenhuma dessas migrations foi aplicada ao banco operacional.**

## Fechamento 12.3 / 12.4 — Telegram homologado em laboratório (22/12/2026 BRT)

Revisões 448a8e2 (regressão) e dc03884 (roteiro real): operador reportou
53/53 testes específicos Telegram, 832 aprovados de 840 na API, zero falhas,
oito condicionais ignorados. Migrations 001–043, ACLs e isolamento de banco
aprovados no PostgreSQL descartável. O roteiro real retornou
MKM_TELEGRAM_LIVE_LAB_OK e a mensagem simulada chegou ao celular. O fluxo
incluiu prova de posse, opt-in, Notification Engine, Outbox, worker, entrega,
ACK e revogação. Isso encerra 12.4 no escopo experimental e valida o uso da
fundação 12.3 nesse fluxo. Ver docs/etapa-12-4-telegram.md para limites e
pendências. Não equivale à ativação operacional, nem à prova física de WAN.
Próxima subetapa: 12.5, e-mail; manter main e produção intactas.

## Fechamento 12.4B — prova física complementar

Operador confirmou revisão 025829a, MKM_TELEGRAM_PHYSICAL_LAB_OK em 3m38s,
e recebimento de ambos os alertas. LAB-MIKROTIK #4, evento real #25 aberto
e resolvido após desconexão/reconexão física. Sem repetição em 30s offline.
Quatro testes unitários adicionais do bridge aprovados na revisão 4aff2b8.
Banco principal somente fonte de leitura experimental; fila, vínculo e
entregas no banco descartável. Sem implantação de notificações em produção.
Ver docs/etapa-12-4b-telegram-fisico.md. Próxima etapa 12.5 — e-mail.

## Fechamento 12.5 — email Brevo homologado em laboratório (23/12/2026)

Etapas 12.5.1–12.5.13 encerradas no escopo experimental. Ver
[etapa-12-5-email.md](etapa-12-5-email.md) para arquitetura, decisões,
correção do cursor e evidências. Revisão final de código 49ccfc9:
896 testes totais, 888 aprovados, 8 condicionais ignorados, zero falhas;
migrations 001–045 e ACL aprovadas. Homologação simulada real
MKM_EMAIL_LIVE_LAB_OK em duas rodadas, com recebimento confirmado;
homologação física MKM_EMAIL_PHYSICAL_LAB_OK em 5m03s, evento de origem
#26 do LAB-MIKROTIK #4, abertura/recuperação do mesmo incidente, 30s sem
repetição, resumo único e revogação; quatro emails recebidos. Política
seletiva mantém qualidade e failover normal no resumo, recorrência e
incidentes prioritários em alertas urgentes, com opt-ins separados.
Bridge de QA somente leitura da origem, destino descartável.
Próxima etapa 12.6: workers permanentes e integração operacional com
privilégio mínimo, segredos, supervisão, autorização e retenção. Não
confundir homologação de laboratório com implantação em produção.
