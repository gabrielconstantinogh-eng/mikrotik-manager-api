# Etapa 12.4 — Telegram (homologado em laboratório; não implantado)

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

## Pendências antes da implantação

A etapa 12.6 tratará processos e privilégios de runtime. Nenhum grant,
endpoint ou serviço ativo; migration 043 homologada somente em laboratório.
Não usar o token real em testes unitários, logs, commits ou fixtures.

## Envio e renovação de desafios

O serviço usa o ID do usuário autenticado fornecido por um chamador interno,
sem exposição HTTP. Envia apenas após COMMIT e liberação da conexão. Não
retorna o desafio nem o chat ID ao chamador. Em resultado de envio incerto,
não reenvia automaticamente; aguarda expiração de 10 minutos. Renovação
somente para destinatário pendente do próprio usuário ativo, com prova
expirada e não consumida. O orçamento de tentativas não é reiniciado durante
a validade. Não há rate limit global de novos cadastros neste lote; deve
existir antes da exposição HTTP. Testes unitários aprovados na regressão agrupada. Nenhuma mudança de schema ou runtime.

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
Teste SQL de ACL/rollback aprovado no laboratório isolado.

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
Sem novas migrations ou ativação do runtime. Testes aprovados na regressão agrupada.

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
## Homologação real (22/12/2026 BRT; 23/12/2026 UTC)

Revisão dc03884bed17f319ddcde80149253a62fb58cb24. Operador executou
deploy/stable/test-telegram-live-lab.sh em 2m39s e reportou o marcador
MKM_TELEGRAM_LIVE_LAB_OK, além de confirmar o recebimento no celular.
Identidade do bot, descoberta privada, envio do desafio, confirmação pelo
long polling com opt-in ainda falso, habilitação explícita, evento sintético
de inacessibilidade de gerenciamento, enqueue autorizado, entrega via worker,
ACK persistido, ausência de entregas elegíveis restantes e revogação do
destinatário foram comprovados. Evento #4, equipamento fictício #7, timestamp
2026-12-23T01:52:47.736Z. Não registrar nonce, código de confirmação,
identificador externo do chat ou credenciais na documentação.

**12.4 encerrada no escopo de laboratório.** Permanecem pendentes: integração
com escritor/scheduler real, operação com grants mínimos, controle global de
taxa, retenção de recibos/outbox, configuração operacional de segredos,
revisão de autorização por equipamento antes de ampliar escopo de acesso,
UX de vinculação e respostas do bot, e ensaio integrado/implantação nas
etapas 12.6–12.9. O backoff do polling não persiste entre reinícios;
o retry_after por entrega persiste. Entrega externa pode duplicar sob
resultado ambíguo. Os oito testes condicionais da regressão não foram
executados. Nenhuma evidência física WAN decorre do cenário sintético.
Nenhuma promoção a main ou mudança de produção; próxima etapa 12.5 (e-mail).

## Complemento 12.4B — teste físico aprovado

O ensaio 025829a confirmou abertura e resolução do incidente real #25 do
LAB-MIKROTIK #4, dois alertas recebidos no celular e 30s offline sem repetição.
Marcador MKM_TELEGRAM_PHYSICAL_LAB_OK, duração 3m38s. Ver
[homologação física](etapa-12-4b-telegram-fisico.md) para estratégia read-only,
espelhamento descartável e limites. Não equivale a implantação permanente.
