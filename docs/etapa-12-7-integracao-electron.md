# Etapa 12.7 — integração Electron

## Lote A.1 — contratos de leitura
Base API 90acb7f; desktop main e15dcce. Flag MKM_NOTIFICATION_API_ENABLED=1
independente de captura e workers, padrão desligado.
Migration 057: funções SECURITY DEFINER com search_path fixo, checagem de
ator e sessão vigente, sem grants diretos em tabelas de notificações.
GET /notifications/recipients?after=&limit=
GET /notifications/recipients/:id/preferences
GET /notifications/recipients/:id/equipments?after=&limit=
GET /notifications/recipients/:id/history?before=&limit=
GET /notifications/recipients/:id/digests?before=&limit=
IDs bigint como strings; paginação 1–100, items/nextCursor, nomes snake_case.
Preferências 404 se indisponíveis; listas sem acesso retornam vazias.
Cache-Control no-store; erros genéricos; rate limit 60/min por configuração
existente do Fastify (IP). Não retorna destino, token, hash, ciphertext,
snapshot nem corpo de mensagem. Histórico de eventos exige escopo atual
e concessão anterior ao job. Lista de equipamentos segue catálogo
compartilhado existente do MKM (não há isolamento multi-tenant).
Não expor ainda endpoints de escrita, confirmação ou credenciais.
Próximo A.2: operações de estado/escopo/preferências por funções restritas;
A.3: enrollment com identidade dedicada, orçamento persistente, vault
e entrega fora de banda. Não usar role ampla ou entregar token no HTTP.
Testes HTTP e SQL negativos preparados; falta fixture positiva de
sessão/isolamento entre usuários e execução real. Não implantado.
REVIEWED_MODES continua vazio; desktop ainda não alterado.

## Lote A.2 — configuração
Migration 058: contratos restritos de estado, escopo e preferências.
PATCH /notifications/recipients/:id/state {enabled:boolean}
DELETE /notifications/recipients/:id (revogação lógica)
PUT/DELETE /notifications/recipients/:id/equipments/:equipmentId
PUT /notifications/recipients/:id/preferences
{urgentEnabled,digestEnabled,sendEmpty:false,localTime,timezone}.
Flag MKM_NOTIFICATION_CONFIG_ENABLED=1 além de API_ENABLED=1;
ambas desligadas por padrão. Nenhuma credencial de provider necessária.
Respostas updated/unchanged; 404 indisponível, 409 limite, 400 inválido,
503 falha genérica. Identidade de JWT, sessão checada sob lock,
ownership do recipient; nenhuma escrita direta concedida à API.
Desabilitar cancela pendências; reabilitar não revive jobs.
Revogar remove proofs e escopo, mantém histórico de identidade.
Grant permite contato verificado mesmo desabilitado, exige monitor
habilitado e equipamento não descomissionado; catálogo compartilhado.
Limites conservadores 100 grants por equipamento e 10000 por contato,
serialização de grants via advisory lock por equipamento, não cobre
escritas administrativas diretas fora do contrato.
Preferências exigem email verificado habilitado, preservam cursor
quando horário/fuso não mudam; reinício de janela quando necessário.
sendEmpty=true explicitamente recusado até cobertura comprovada.
Sem garantia de cancelar envio externo em andamento. Locks podem
conflitar com descomissionamento; rollback/503, não retry cego.
Testes negativos SQL e seis HTTP preparados, não executados.
Falta fixture positiva com sessões reais e concorrência do contrato;
enrollment/proofs HTTP e role dedicada ficam no A.3.
Sem implantação, sem alteração do Electron ou liberação dos workers.

## Lote A.3 — contratos de vinculação (primeira parte)
Migration 059: reserva persistente de envio antes de criar/renovar
desafio, transação única, destinatário selado e hash SHA256, validade
10min, renovação somente expirada, 10 contatos não revogados/canal.
Confirmação email vincula sessão/actor, 5 erros por proof e orçamento
persistente 20/10min; confirmação Telegram permanece no polling
autenticado pelo chat. Verificação não habilita alertas.
Role mkm_notify_enroll NOLOGIN, somente funções de preparo, leitura
de destino para renovação e pausa de canal. Sem grants de ciphertext
à API. Broker JS entrega por adaptadores existentes e não devolve código.
Rotas HTTP desenvolvidas com broker injetado: POST enrollment,
recipients/:id/renew, recipients/:id/confirm-email. Não registradas
no app principal ainda: falta transporte Unix socket protegido,
identidade peer dedicada e unidade de serviço com LoadCredential,
testes positivos reais de sessão/proof, isolamento e integração HTTP.
Não usar broker com pool ou segredos da API. Não liberar produção.
Destinatário revogado não pode ser recadastrado com mesmo endereço
por enquanto (unique anterior), requer política explícita de rebind.
Possível entrega em trânsito após revogação; falha ambígua não reenvia.
Testes negativos SQL e unitários preparados; não executados.

## Lote A.3 — transporte e integração candidata
Socket Unix fixo /run/mkm-notification-enrollment/broker.sock,
HTTP local POST /enrollment, JSON limitado a 4KiB, concorrência 4,
timeout, sem retry automático, allowlists de entrada e resposta.
API registra rotas somente com as três flags (API, CONFIG,
ENROLLMENT_API_ENABLED=1). Sem credenciais de provider na API.
Unit separada mikrotik-enrollment-broker.service, usuário/grupo
mkm_notify_enroll, RuntimeDirectory 0750, socket 0660, LoadCredential.
Instalação exige adicionar exclusivamente a conta OS da API ao
grupo do broker, confirmar ACL e reiniciar sessão/serviço da API.
Não fazer isso agora. Peer fragment inclui sétima role, testes
cross-role, outro DB e TCP negado no container. Role NOLOGIN fora
do laboratório. Entrypoint REVIEWED=false é bloqueio de release
independente da flag. Unit candidata não instalada.
Teste Unix real no processo Node, fixture PostgreSQL positiva com
dois usuários e sessões, prova errada/correta, enable, scope,
preferência, leitura e revoke; sem envio externo. Ainda não executado.
Rebind de endereço revogado continua bloqueado pelo unique.
Limitações: socket ACL confia nos membros do grupo, não autentica
UID por SO_PEERCRED; timeout não desfaz envio externo; nenhuma
garantia de envio único após perda de resposta. Testar broker em
processo separado com ACL real e provedores simulados antes de
liberar produção. Não declarar integração operacional aprovada.

## Primeira regressão agrupada do Lote A (2beecf7)
VPS: NOTIFICATIONS 260/260 PASS, API PASS (8 skips), SYSTEMD PASS.
POSTGRES FAIL 3 na fixture positiva de enrollment: parâmetro OUT
status colide com coluna status em mkm_notify_enrollment_prepare.
ACL negativa de enrollment passou antes da falha. Duração 1m23s.
Correção da migration 059 ainda não implantada: qualificação de
colunas nas consultas de cadastro/renovação e confirmação. Fixture
positiva sequencia operações mutáveis em IF separados e verifica replay.
Reexecutar apenas harness PostgreSQL descartável; sem alteração em
JS ou units. Não criar migration de reparo para schema nunca implantado.
Não declarar lote homologado até obter resultado real.

## Homologação acumulada do Lote A e passagem para Electron
Evidência: saída da VPS fornecida pelo usuário, revisão 77e2a9f,
test-primary-database-security.sh, duração 1m04s, sem erros.
Migrations 001–059 e todos os testes PostgreSQL do roteiro aprovados.
Marcadores:
- MKM_NOTIFICATION_API_READ_CONTRACTS_OK
- MKM_NOTIFICATION_API_CONFIGURATION_OK
- MKM_NOTIFICATION_ENROLLMENT_CONTRACTS_OK
- MKM_NOTIFICATION_API_ENROLLMENT_LIFECYCLE_OK
- MKM_NOTIFICATION_PEER_ISOLATION_OK
- MKM_NOTIFICATION_SESSION_RECOVERY_OK
- MKM_STAGE_11_DATABASE_SECURITY_OK

A fixture positiva confirma cadastro selado sintético, leitura por
sessão/usuário, rejeição cross-user, prova errada/correta e replay,
ativação explícita, escopo, preferências e revogação. Peer isolation
inclui sete roles com negativas cross-role, outro DB e TCP.
Resultados acumulados: NOTIFICATIONS 260/260, API PASS com 8 skips
e SYSTEMD PASS em 2beecf7; POSTGRES PASS em 77e2a9f. Não houve
execução única de todos os grupos no mesmo commit. Correção restrita
ao SQL 059 e fixture. Lote A aprovado no escopo testado para iniciar
Lote B (Electron HTTP/IPC/preload e tela principal).
Não implica homologação operacional do broker independente, ACL
real do socket entre processos, envio real ou confirmação Telegram
integrada por HTTP. Rebind de contato revogado, testes de renovação,
limites e integração final seguem pendentes. API e broker continuam
desabilitados por padrão; REVIEWED=false e REVIEWED_MODES vazio.
Nenhum merge, migration ou ativação em produção autorizado.

## C.3 — laboratório de integração HTTP/broker (primeira rodada)
Modo MKM_NOTIFICATION_PROCESS_LAB=1 MKM_NOTIFICATION_ENROLLMENT_LAB=1
no harness descartável existente. Reutiliza cópia Node e libatomic;
não inicia os seis workers, não repete carga/restart. PostgreSQL real,
roles peer, broker em processo separado e socket Unix com modo 0660.
Fastify inject com JWT sintético, sessão real, rotas reais e pool API
restrito; email via adaptador real com fetch simulado, confirmação
HTTP, estado, grant/remove, preferências, histórico e revoke;
Telegram via envio simulado e polling real em processo separado.
Provas sintéticas em arquivos 0640 no diretório descartável 2750,
grupo compartilhado exclusivamente para simulação (inclui poll);
nenhuma prova/copias exportadas do container. Conta email worker
fora do grupo deve falhar no socket. Não equivale à ACL definitiva.
Não é servidor HTTP para Electron, nem valida app.js integral,
login real, IPC, systemd, entrega real ou renovação. Próxima rodada
laboratório interativo isolado acessível ao desktop. Não executado.
Produção permanece bloqueada.

### C.3.1 — primeira tentativa d92662d
VPS: 1m07s, PostgreSQL/ACL/lifecycle/peer aprovados. Saída interrompida
após docker cp Node; sem marcador final. Causa exata não comprovada.
Preflight nativo agora captura ldd completo antes de buscar libatomic,
evita pipeline com awk exit antecipado, fallback cache ldconfig x86-64,
e registra localização de falha sem imprimir comando ou segredos.
Readiness do broker e fases identificadas no stdout. Sem alterações
no runtime produtivo; repetir apenas laboratório descartável C.3.1.

### C.3.1 — homologação aprovada (e2f8562)
Evidência: saída da VPS fornecida pelo usuário, duração 1m14s.
Migrations 001–059, ACL, ciclo de vida SQL e isolamento peer aprovados.
Preflight detectou libatomic ausente, copiou a biblioteca isolada e
confirmou dependências resolvidas e Node v26.13.1.
Marcadores confirmados:
- MKM_ENROLLMENT_BROKER_READY
- MKM_ENROLLMENT_SOCKET_DENIED_OK
- MKM_ENROLLMENT_HTTP_LIFECYCLE_OK
- MKM_ENROLLMENT_TELEGRAM_POLL_OK
- MKM_NOTIFICATION_ENROLLMENT_INTEGRATION_OK
- MKM_NOTIFICATION_PROCESS_LAB_OK

Broker em processo independente, socket Unix com ACL de laboratório,
Fastify inject com JWT sintético e sessões PostgreSQL reais, provedores
simulados, polling independente e confirmação Telegram persistida.
Aprovado no escopo C.3.1. Não constitui homologação do app.js integral,
login real, Electron IPC, renovação, systemd definitivo ou entrega
externa real. C.3.2 deve preparar ambiente interativo isolado, com
identidade e dados descartáveis, acesso restrito e limpeza explícita.
Não habilitar flags na produção nem fazer merge automaticamente.

## C.3.2 — laboratório interativo candidato
Opt-in PROCESS_LAB=1 ENROLLMENT_LAB=1 INTERACTIVE_LAB=1.
Reutiliza container network none, sem porta publicada, sem mount
do host. API de notificações escuta loopback interno; authRoutes
real com pool dedicado e conta sintética aleatória, JWT aleatório,
mesmas rotas de notificações. Argon2 nativo requer compatibilidade
do binário do host com imagem. Bridge stdio fixo via docker exec,
cliente SSH no notebook. Código sintético de email no console
do operador; polling Telegram simulado automático após envio.
Somente destinos integration@example.org e 987654321.
Não é app.js completo, não há dashboard/monitoramento geral
nem workers de entrega ativos. Histórico pode ficar vazio.
Sessão dura enquanto script foreground estiver aberto; Ctrl+C
limpa container. Não usar credenciais/endereço reais. Não executado.

## C.3.2 — homologação interativa aprovada (30/12/2026)
Revisões exercitadas: Electron 0db5658 e API 4cc1189.
Evidência: checklist de homologação enviado pelo operador, 20/20
cenários aprovados. Inicialização da API confirmada e login real no
Electron após autenticação SSH por chave. Não houve necessidade de
alterar configuração do sshd. Nenhuma credencial registrada aqui.

- Email (4/4): solicitação, código sintético recebido no console,
  confirmação pelo Electron, destinatário verificado.
- Telegram (3/3): solicitação, confirmação via polling simulado,
  destinatário verificado.
- Configuração (4/4): habilitar, autorizar equipamento de laboratório,
  desabilitar/reabilitar, remover/restaurar autorização.
- Digest (5/5): alertas imediatos, resumo diário, horário 18:00,
  America/Sao_Paulo, persistência das preferências.
- Final (4/4): consultar ambos históricos, persistência após fechar
  e reabrir Electron, revogação no fim do teste.

Aprovado no escopo interativo. Consulta dos históricos não comprova
entregas reais. Persistência ao reiniciar Electron não comprova
persistência após destruir container. Resultado npm test na revisão
C.3.2 não foi fornecido; 105/105 confirmados na revisão Lote B.
Pendências: revisão visual e regressão final Lote D, renovação,
rebind, runtime systemd e testes de provedor real antes de produção.
Encerrar Electron e túnel, Ctrl+C no script da VPS para remover o
container descartável. Sem merge nem habilitação de produção.

## Lote D — regressão de renovação
MKM_NOTIFICATION_FINAL_LAB=1 junto com PROCESS_LAB e ENROLLMENT_LAB
ativa testes adicionais após lifecycle HTTP e polling existentes.
Verifica renovação antecipada e cross-user negadas, expiração real no
PostgreSQL descartável, código expirado recusado, renovação preserva ID,
código anterior recusado, novo código aceito, replay recusado,
renovação após verificação recusada e novo vínculo de endereço revogado
recusado. Apenas DBA do container acelera tempo do fixture e limpa
buckets descartáveis entre fases; não representa teste de duração
real de cooldown. Política de revogação definitiva mantida; rebind
exige revisão separada. Nenhuma alteração de migrations/ACL/produção.
Regressão ainda não executada. Chat ID automático fica para revisão
do runtime real do bot; não adicionar envio sem rate limit.

## Lote D — resultados de regressão (30/12/2026)
Evidências fornecidas pelo operador: Electron 44784bb, npm test
108/108 aprovados, zero falhas/cancelamentos/skip/todo, 7438,78 ms.
Inclui projeção send_empty, expiração e mensagens sanitizadas,
sintaxe JSX. Warning MODULE_TYPELESS_PACKAGE_JSON não bloqueante.
API 4b572c7, harness PostgreSQL descartável com PROCESS_LAB=1,
ENROLLMENT_LAB=1 e FINAL_LAB=1, duração 1m18s, migrations 001–059,
isolamento peer, contratos SQL e integração HTTP/broker/polling.
Marcadores:
- MKM_ENROLLMENT_BROKER_READY
- MKM_ENROLLMENT_SOCKET_DENIED_OK
- MKM_ENROLLMENT_HTTP_LIFECYCLE_OK
- MKM_ENROLLMENT_TELEGRAM_POLL_OK
- MKM_ENROLLMENT_EARLY_RENEW_DENIED_OK
- MKM_ENROLLMENT_RENEWAL_AND_REVOKE_POLICY_OK
- MKM_NOTIFICATION_FINAL_LAB_OK
- MKM_NOTIFICATION_ENROLLMENT_INTEGRATION_OK
- MKM_NOTIFICATION_PROCESS_LAB_OK

Regressão solicitada aprovada. Renovação exercitada com expiração
acelerada e limpeza de buckets exclusivamente no container, não
teste de cooldown em tempo real. Homologação C.3.2 anterior 20/20
permanece válida para as revisões ali registradas; alterações
visuais/comportamentais do Lote D ainda não exercitadas ao vivo.
Suíte npm test completa da API não foi executada nesta rodada.
Pendente confirmação visual final do Electron, revisão operacional,
systemd definitivo, credenciais e provedores reais, política futura
de rebind e descoberta de Chat ID. Sem merge ou liberação produtiva.
