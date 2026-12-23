# Etapa 12.5 — E-mail seletivo e resumo diário

Base 181193e, Telegram 12.4/12.4B homologado. 12.5.1: operador confirmou
envio real HTML pelo Brevo via HTTPS 443 na VPS InterServer, após corrigir
HTTP 403 ajustando Read & Write da chave API. Remetente Gmail verificado,
sem domínio próprio. Sem SMTP local. Não registrar chave ou endereços reais.
Não afirmar entregabilidade geral com base em um envio.

## Decisões
Telegram permanece inalterado. E-mail imediato apenas para incidentes
prioritários confirmados e recorrências; recuperação imediata se houve
alerta de abertura; problemas menores agregados por destinatário/período
em resumo diário no horário e fuso escolhidos. Propostas a validar: três
quedas distintas em 60 min ou cinco em 24h, com supressão por episódio de
recorrência. Não inferir falha WAN/WireGuard de erro REST. Não contar
observações repetidas como incidentes. Resumo usa dados e regras, não IA.
Persistir preferências, janelas, identidade do digest e fila; não fabricar
evento de monitoramento para representar relatório. Revisar retenção e
autorização antes de implantação. Provedor aceitou não significa inbox.

## Lote 12.5.2–12.5.4
Cliente Brevo com fetch nativo, endpoint fixo, HTTPS, sem redirects, timeout
15s e AbortSignal; um destinatário, HTML e texto; erro sanitizado, 429 com
Retry-After quando válido. 401/403 tratados como configuração/permissão;
400/422 rejeição de requisição sem inferir endereço inválido. Resultado
ambíguo nunca declarado sucesso. Sem retry automático nem idempotência
externa garantida. Não registrar resposta bruta ou messageId.
Vinculação por desafio canônico de 32 bytes, hash persistido, validade de
10 minutos, envio após COMMIT, renovação só após expiração, confirmação
pelo usuário ativo proprietário, tentativas negativas persistidas, opt-in
separado. Nenhum endpoint/IPC nesta rodada. Limite de cadastros por usuário,
rate limit global e segurança de logs obrigatórios antes de expor endpoints.
Templates HTML simples compatíveis com clientes de e-mail e texto puro;
somente projeção enumerada e IDs, sem detalhes livres, UTC; duração na
recuperação se timestamp inicial válido. Sem dependência nova.
Testes unitários adicionados; execução pendente. Sem migration, runtime,
alteração Telegram, main ou produção.

## Próximos lotes
12.5.5 política seletiva, 12.5.6 correlação, 12.5.7 digest, 12.5.8 agenda
persistente, 12.5.9 adaptadores e outbox, 12.5.10 regressão, 12.5.11 envio
real, 12.5.12 homologação física, 12.5.13 documentação. Workers permanentes
e privilégios mínimos na 12.6; UI na 12.7.

## Lote 12.5.5–12.5.7 — fundação pura
EmailNotificationPolicy chama a política existente para autorização, silêncio,
evidência e transição. Telegram e enfileiramento existentes não mudam. Qualidade,
failover/failback e recuperação sem abertura aceita vão ao resumo. Falha de
gerência e indisponibilidade WAN comprovada são urgentes; queda isolada com
redundância comprovada vai ao resumo, mas queda crítica sem redundância
comprovada é urgente como falha de link, sem afirmar perda total de internet.
Opt-ins independentes; cooldown imediato não elimina histórico elegível.
Recuperação imediata depende de aceitação anterior da abertura, não de mera
intenção enfileirada. O futuro publicador deve resolver corrida entre abertura
pendente e recuperação; nenhum caller integrado neste lote.

CorrelationEngine conta intervalos distintos por equipamento/interface,
unindo sintomas sobrepostos ou contíguos e deduplicando IDs. Limites
provisórios 3 em 60min ou 5 em 24h, janela por início, histórico completo.
Marcador persistido futuro por destinatário/link: no máximo um novo alerta
por 24h e apenas com novo episódio; decisão conservadora, não rearmamento
por estabilidade ainda. O repositório futuro deve carregar intervalos que
cruzam a janela e verificar evidência histórica; não confiar em flags HTTP.
Sem tipo WireGuard específico no schema existente.

DailyDigestEngine agrega projeções previamente autorizadas e elegíveis por
equipamento/interface/tipo, com janela semiaberta, contagens de abertura,
resolução, transições pontuais, pendências ao fim, duração recortada e
ordenação por gravidade. Duração é soma de incidentes por grupo, não downtime
único nem disponibilidade; não inventar disponibilidade sem cobertura.
Não incluir mensagens livres, IPs ou detalhes. Falha fechada se histórico
incompleto ou escopo indevido. Ainda não há SQL, template final de digest,
agenda, identidade persistente ou envio. Os limites de entrada não autorizam
truncar silenciosamente resultados. Próximo lote 12.5.8–12.5.9 deve definir
persistência, consulta histórica autorizada, deduplicação transacional e
adaptadores. 15 testes novos de fundação; execução pendente.

## Lote 12.5.8 — agendamento persistente
Migration 044 exige 043 e owner isolado. Três tabelas sem grants de runtime:
preferências por destinatário email (opt-ins independentes), identidades de
resumo e marcador de recorrência por destinatário/equipamento/interface.
FK composta impede Telegram. Marcador reservado, ainda sem escritor.
Horário padrão 18:00 America/Sao_Paulo, resumo vazio desativado por padrão;
todos os opt-ins inicialmente falsos. Preferências só podem ser alteradas
pelo proprietário ativo de destinatário verificado e habilitado, dentro
de transação e com auditoria sem dados pessoais. Horário e fuso validados
em Node e catálogo PostgreSQL. A próxima ocorrência local é calculada
no PostgreSQL (gap DST deslocado, overlap usa interpretação padrão do
PostgreSQL, testado por fixtures propostas). Sem depender do TZ do SO.
Primeira janela começa no opt-in; mudança de horário/fuso cancela pendentes
e inicia nova janela a partir da alteração, sem backfill do intervalo
abandonado. Mudança apenas de send_empty/urgente mantém cursor; send_empty
é snapshot do run. Uma identidade por destinatário/data local e por
destinatário/limite UTC, inclusive após mudança de fuso. Conflitos avançam
cursor sem recriar relatório, podendo suprimir a segunda janela da mesma
data. Limite de janela 26h; falha fechada em transições excepcionais.
Scheduler opt-in explícito, sem timer ou runtime, relógio do banco, lotes
1–100 destinatários (25 padrão), uma fronteira por destinatário por ciclo,
locks do vínculo/usuário/preferências e SKIP LOCKED no vínculo. Inserção do
run e avanço do cursor atômicos; rollback não perde a fronteira. Reinício
processa fronteiras vencidas em ciclos subsequentes, até 48h de atraso
para pendente; anteriores registrados skipped_expired, sem envio.
O futuro consumidor deve revalidar expiração também antes da entrega,
evitando backlog antigo de runs já pendentes. Trigger de desativação/
revogação do vínculo email limpa opt-ins e cancela runs pendentes, sem
alterar Telegram. Reativação exige novo opt-in. Desativação de usuário
bloqueia o scheduler, mas tratamento de reativação de conta e cancelamento
de jobs de entrega ainda precisa ser definido antes do runtime (12.6).
Função trigger usa direitos do invocador; revisar grants futuros.
Não existe entrega de digest, materialização de histórico, template final
ou geração de eventos fictícios nesta fase. 7 testes unitários novos e
rehearsal SQL de ACL, timezone/DST, constraints, deduplicação e opt-out
incluído no script descartável principal. Não executados ainda.
Migrations 001–044 somente em futura homologação descartável, nunca no
banco operacional. main, serviços e scripts Telegram 001–043 intactos.

## Lote 12.5.9 — publicação e entrega
Migration 045 mantém outbox de eventos (041) e estende runs (044) com fila
própria de digest, snapshot estruturado, lease, retry e ACK. Não fabricar
eventos para relatórios. Ledger de IDs elegíveis por destinatário, sem PII;
FK impede apagar eventos referenciados até política de retenção (12.6).
Publicador interno exige autorização de equipamento e leitor de evidências
confiáveis injetados; trava destinatário/preferências, valida transição e
idade, aplica política seletiva, consulta abertura aceita e cooldown,
correlaciona histórico confirmado (pathVerified para internet down), grava
ledger quando digest opt-in e intenção urgente/marker na mesma transação.
Não usar wrapper genérico de enqueue como entrada de email operacional.
Abertura ainda pendente quando recuperação ocorre: recuperação vai ao digest,
não há reconciliação imediata posterior; alertas são transições históricas.
Histórico de correlação incompleto não gera alerta de recorrência.
Digest inclui também críticos elegíveis (visão gerencial), somente eventos
observados pelo publicador enquanto opt-in, não backfill. Resolver escopo
explicitamente e atestar cobertura antes de materializar; sem caller real,
não afirmar completude de coleta ou disponibilidade. Snapshot limitado,
100 grupos exibidos e totais completos, indicação de grupos omitidos.
Digest vazio só se send_empty. Expiração absoluta 48h desde janela;
lease 60s, worker 30s, máximo 12 tentativas, backoff e Retry-After limitado
pela expiração. Revalidação de vínculo, usuário, opt-in, lease e escopo antes
do envio, sem segurar transação durante HTTP. Opt-out/revogação e mudança
de agenda cancelam pendências/leases e limpam ledger; mudança de urgentes
cancela apenas fila de eventos. Não pode cancelar envio já em trânsito.
Worker compartilhado aceita digestId somente no canal email, preserva
payload antigo de Telegram. Aceitação do Brevo é ACK interno, não inbox.
401/403 e 400/422 são falhas de configuração/requisição retryáveis até
limite, sem inferir destinatário inválido; resultado ambíguo pode duplicar.
Sem idempotência externa, webhooks de bounce ou controle global de taxa.
Integração do escritor real, resolução de escopo/evidência, retenção,
reativação de contas, rate limit e grants mínimos permanecem para 12.6.
Nenhum runtime ativado; migration apenas no laboratório futuro.

### Testes da 12.5.9
12 novos casos unitários (publisher, adaptadores, payload do worker, materialização,
lease e retry). Rehearsal SQL 045 integrado ao script principal descartável;
valida ausência de grants, snapshot/lease obrigatórios e cancelamento seletivo.
Não executados nesta rodada. A autorização de equipamento exige true literal.
A janela de recuperação de relatório não é promessa de entrega exatamente uma vez.
Próximo: 12.5.10 regressão agrupada e correções antes de usar Brevo real.

## 12.5.10 — regressão aprovada
Revisão f7a578b41251b22d87375262e52137a4d826eec0, execução VPS informada
pelo operador: 191/191 notificações; API 885 aprovados, 8 condicionais
ignorados, 893 totais, zero falhas; migrations 001–045 e ACL aprovadas,
MKM_EMAIL_DIGEST_SCHEDULE_ACL_OK, MKM_EMAIL_DELIVERY_OUTBOX_ACL_OK,
MKM_PRIMARY_PEER_ISOLATION_OK, MKM_STAGE12_5_REGRESSION_OK.
Tempo total 1m18s; checkout limpo. Sem implantação.

## 12.5.11 — roteiro de envio real
deploy/stable/test-email-live-lab.sh: container PostgreSQL 16 isolado,
socket privado, migrations/ACL 001–045, sem .env, lock exclusivo, limpeza
automática. Chave digitada ocultamente, sem arquivo ou log. Confirmação
explícita de até cinco envios para endereço escolhido pelo operador.
Desafio real recebido por email e colado ocultamente no terminal (até 8min).
Node usa cliente, enrollment, policy/publisher, correlation, worker,
scheduler, materializer e adaptadores reais. Eventos sintéticos no banco
descartável, escopo/evidência restritos a fixture. Duas quedas históricas
fechadas + terceira abertura atual; aceleração apenas do cursor da agenda
do laboratório, sem alterar relógio. Cinco mensagens: confirmação,
abertura urgente, recuperação, recorrência, resumo consolidado. Verifica
fila vazia para qualidade e reexecução, opt-out por revogação e ACKs.
Não testa coletor real, entrega efetiva na caixa de entrada (operador
confirma), nem privilégios definitivos do worker (laboratório usa postgres).
Não tenta novamente automaticamente em erro de envio. Roteiro preparado,
execução pendente. Sem mudança main/produção.

### 12.5.11 — primeira execução parcial e correção
Operador confirmou recebimento das quatro mensagens (confirmação,
abertura, recuperação, recorrência). Migrations e ACL 001–045 aprovadas;
latência/perda de pacotes não geraram alertas urgentes. Falha em
digest_schedule, antes do quinto envio. Causa provável por inspeção:
cursor acelerado usava statement_timestamp() com microssegundos,
pg Date perde precisão e o UPDATE compara com valor truncado. O log
original não distingue a exceção, portanto diagnóstico não confirmado.
Corrigido cursor SQL exato para INSERT e UPDATE, fixture acelerada
normalizada em milissegundos e teste unitário adicional. Modo
--digest-only repete verificação real e resumo (máximo 2 mensagens);
alertas anteriores reproduzidos com transporte simulado, sem reenvio.
Reexecução verifica cursor, materialização, entrega e revogação.
Diagnóstico sanitizado inclui código permitido. Correção aguarda execução;
não declarar 12.5.11 concluída antes do recebimento do resumo.

### 12.5.11 — homologação real aprovada
Revisão 85d82a3c37bbf665210700ffbdacc3ef321adc5f, execução --digest-only
informada pelo operador: 8/8 testes do agendador, zero falhas; migrations
001–045 e ACL aprovadas; cursor avançado e identidade diária única;
materialização e entrega real do resumo, reexecução sem duplicidade;
revogação e bloqueio de novos envios. Marcador MKM_EMAIL_LIVE_LAB_OK.
Tempo total 1m51s. Operador confirmou recebimento das duas mensagens.
Combinadas com a primeira execução (quatro mensagens reais recebidas),
as evidências cobrem confirmação, abertura, recuperação, recorrência e
resumo. Nesta segunda execução, alertas urgentes usaram transporte simulado.
A correção passou no teste direcionado; causa original permanece provável,
não isolada experimentalmente. Regressão completa anterior em f7a578b;
não reexecutada integralmente após a correção. Sem implantação, sem
alteração do banco operacional. Próxima etapa 12.5.12: LAB-MIKROTIK físico.

## 12.5.12 — roteiro de homologação física
Novo test-email-physical-live-lab.sh LAB-MIKROTIK-4-PHYSICAL exige checkout
isolado conhecido, root, branch de desenvolvimento limpa, sem .env, locks
email e Telegram físico, container postgres:16 --network none, socket
privado e migrations/ACL 001–045. Origem reutiliza telegram-physical-source
sem alteração: SELECT fixo read-only por peer postgres, somente equipamento
#4 LAB-MIKROTIK, baseline online/fresco/sem incidentes. Nenhum write de
laboratório no banco operacional. Bridge recebe publicador email injetado;
default Telegram preservado. Espelha somente abertura/resolução confirmadas
de equipment_unreachable, mesma identidade de origem, com idade e estado
validados. Publicador real, destinatário verificado/opt-in, filas e workers.
Evidência de WAN não é fabricada. Máximo 4 mensagens reais: confirmação,
abertura, recuperação e resumo da janela física; manter cabo desconectado
30s após alerta para checar ausência de repetição. Reconectar imediatamente
se houver falha/interrupção. Resumo acelera cursor apenas no destino e
contém um incidente resolvido; não representa relatório global ou SLA.
Escopo atestado apenas da fixture espelhada. Revogação e reexecução sem
duplicidade verificadas. Dois testes adicionais do bridge, execução
pendente. Regressão completa deve ser executada antes do roteiro físico.
Sem serviços permanentes, grants definitivos ou migrations em produção.

### 12.5.12 — homologação física aprovada
Revisão 49ccfc9b7bed93cd44e2f9790338a591bd11639d, operador reportou
regressão final: 896 testes, 888 aprovados, 8 condicionais ignorados,
zero falhas, duração 36,812s. Inclui correção de precisão do cursor e
dois testes adicionais do bridge; regressão anteriormente pendente
agora executada. Migrations 001–045 e verificações ACL aprovadas.
LAB-MIKROTIK #4 iniciou online, sem incidentes; evento real #26
aberto após desconexão ether1, alerta aceito pelo Brevo; 30 segundos
offline sem nova entrega; reconexão resolveu o mesmo evento. Cursor
avançou, resumo exclusivamente do incidente físico resolvido,
materialização e entrega aprovadas, sem duplicação na reexecução.
Revogação bloqueou novos envios. Operador confirmou recebimento das
quatro mensagens (confirmação, abertura, recuperação, resumo).
Marcador MKM_EMAIL_PHYSICAL_LAB_OK, tempo total 5m03s.
O banco operacional foi apenas fonte de leitura do laboratório;
o monitor operacional continuou registrando o incidente naturalmente.
Sem implantação de migrations ou workers no banco operacional.

## 12.5.13 — encerramento da integração email em laboratório
Status: 12.5.1–12.5.13 concluídas no escopo experimental. Evidências
consolidadas em 12.5.10–12.5.12. Telegram preservado. Brevo REST HTTPS,
sem SMTP local; credenciais não registradas no repositório. Política
seletiva, recorrência, destinatário verificado com opt-in, resumo
persistente por horário/fuso, filas, leases, retries e revogação
homologados conforme os cenários descritos. Não é autorização para
deploy nem comprovação de entrega exatamente uma vez em falhas
ambíguas. Não há medição de disponibilidade WAN ou WireGuard neste teste.

Pendências para 12.6 (runtime operacional):
- ligar publicadores às transações reais de monitoramento, com escopo,
  autorização e evidência histórica confiáveis; não usar bridge de QA;
- definir roles/grants mínimos, serviço e supervisão dos workers,
  armazenamento de segredos, limites de envio e controle de abuso;
- retenção do ledger/snapshots/outbox, expiração, reativação de contas,
  reconciliação de entregas e observabilidade operacional;
- homologar concorrência e reinícios no ambiente integrado, rever
  política de recorrência e de cobertura antes de qualquer rollout.
12.7: integração Electron e preferências; 12.8: homologação integrada;
12.9: implantação controlada. WAN física e diagnóstico específico
WireGuard continuam fora do escopo aprovado. main e produção intactas.
