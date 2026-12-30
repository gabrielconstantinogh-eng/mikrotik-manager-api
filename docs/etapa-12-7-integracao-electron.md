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
