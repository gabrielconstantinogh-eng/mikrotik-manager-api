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
