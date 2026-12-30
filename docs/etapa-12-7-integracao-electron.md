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
