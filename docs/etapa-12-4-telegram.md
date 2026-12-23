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

Deduplicação persistente de updates (inclusive tentativas inválidas),
polling com controle de concorrência e backoff, resolução autorizada de destinatários e
eventos no worker, retry_after persistido, regressão e teste real de
vinculação e entrega. A etapa 12.6 tratará processos e privilégios de
runtime. Nenhuma migration, grant, endpoint ou serviço ativo neste lote.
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
