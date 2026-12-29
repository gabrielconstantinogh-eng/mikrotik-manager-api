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
