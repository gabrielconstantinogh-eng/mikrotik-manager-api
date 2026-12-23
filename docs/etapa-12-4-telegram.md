# Etapa 12.4 — Telegram (experimental)

Bot API via HTTPS, fetch nativo, sem dependência nova. Teste real getMe,
getUpdates e sendMessage confirmado pelo operador em 22/12/2026. Cliente
e parser: 16 testes aprovados no laboratório, commit 8b675cf.

## Vinculação e mensagens

- Apenas conversas privadas, identidade do remetente igual à do chat.
- O desafio de 32 bytes da etapa 12.3 deve ser enviado pelo servidor ao
  destino cadastrado, nunca devolvido ao frontend. O serviço interno telegramEnrollmentService realiza o envio após commit
  e permite renovar provas expiradas somente ao usuário ativo vinculado.
- confirmTelegramUpdate autentica o destino cifrado, bloqueia o registro
  durante a verificação e só então delega ao serviço de prova existente.
  A confirmação não habilita alertas. O chamador deve usar uma transação
  e confirmar também os resultados negativos que registram tentativas.
- O adaptador aceita apenas updates obtidos pelo transporte autenticado
  do bot; não registrar endpoint público para essa função.
- Formatter usa metadados enumerados e IDs internos; não replica campos
  livres de eventos, endereços ou segredos. Horário UTC por enquanto.
- Falha de gerenciamento não é prova de falha da WAN.

## Pendências antes da homologação

Regressão e teste real de
vinculação e entrega. A etapa 12.6 tratará processos e privilégios de
runtime. Nenhum grant, endpoint ou serviço ativo; migration 043 experimental.
Não usar o token real em testes unitários, logs, commits ou fixtures.

## Envio e renovação de desafios

O serviço usa o ID do usuário autenticado fornecido por um chamador interno,
sem exposição HTTP. Envia apenas após COMMIT e liberação da conexão. Não
retorna o desafio nem o chat ID ao chamador. Em resultado de envio incerto,
não reenvia automaticamente; aguarda expiração de 10 minutos. Renovação
somente para destinatário pendente do próprio usuário ativo, com prova
expirada e não consumida. O orçamento de tentativas não é reiniciado durante
a validade. Não há rate limit global de novos cadastros neste lote; deve
existir antes da exposição HTTP. Testes unitários adicionados, ainda não
homologados. Nenhuma mudança de schema ou runtime.

## Long polling (migration 043)

Componente desligado por padrão, execução explícita com AbortSignal. Identidade
numérica do bot verificada via getMe antes de getUpdates. Lock consultivo de
sessão por bot durante cada ciclo; conexão dedicada enquanto aguarda HTTP,
sem transação aberta durante a espera. Recibo e processamento da prova na
mesma transação; tentativas inválidas também são deduplicadas. Offset avança
somente após commit, é volátil e descartado após 24h sem avanço. Recibos não
contêm conteúdo, chat ID ou segredo. Não há expurgo automático nesta fase.
Backoff exponencial limitado a 300s para falhas comuns; 429 respeita retry_after
em memória. Reinício perde o backoff; persistência operacional pendente.
Lock local ao mesmo banco, não protege de consumidores externos usando o token.
Sem resposta automática a /start ou /confirm nesta fase. Sem grants de runtime.
Teste SQL de ACL/rollback incluído no laboratório isolado; testes ainda pendentes.

## Delivery adapter

O worker injeta a identidade e token da lease somente no contexto interno
do adaptador. O payload opaco permanece inalterado. A consulta exige lease
válida, não expirada, canal correto, destinatário habilitado e verificado,
usuário ativo e correspondência exata do evento/ação/destinatário.
O adaptador abre o vault e formata apenas os campos permitidos. Não envia
token da lease, detalhes livres ou conteúdo do banco ao provedor.
A leitura autorizada é imediatamente anterior à entrega, sem manter lock
durante HTTP; opt-out concorrente não pode cancelar envio já em andamento.
Eventos são renderizados como transições históricas (não como estado atual).
Não há ainda ACL por equipamento; o escopo de usuários é o da etapa 12.3.
HTTP 400/403: rejeição permanente; credencial inválida: falha temporária;
transporte incerto: UNKNOWN_OUTCOME. Não há exatamente uma entrega externa.
O retry_after válido é persistido em next_attempt_at como mínimo do backoff,
limitado pela expiração do job. Não é um bloqueio global do bot; a política
global entre polling, enrollment e entregas fica para controles operacionais.
Sem novas migrations ou ativação do runtime. Testes ainda não executados.

## Homologação automatizada (22/12/2026)

Operador confirmou commit 448a8e2: 53/53 testes Telegram, regressão 832/840
(8 ignorados, zero falhas), migrations e ACL aprovadas no PostgreSQL descartável.
O roteiro manual deploy/stable/test-telegram-live-lab.sh reproduz a preparação
isolada do banco e executa vinculação e entrega reais com dados sintéticos.
A descoberta usa nonce aleatório em conversa privada. O evento enviado recebe
prefixo de laboratório no transporte. Não inicia o coletor nem serviços.
Usar somente o bot dedicado ao laboratório: getUpdates confirma mensagens
anteriores, portanto não executar contra bot operacional. O roteiro usa
superusuário somente no container descartável; não homologa grants de runtime.
Teste real ainda pendente.
