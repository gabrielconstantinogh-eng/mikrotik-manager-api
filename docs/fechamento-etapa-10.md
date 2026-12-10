# Etapa 10 — Gateway administrativo: fechamento e critérios de merge

**Data:** 10/12/2026. **Estado:** desenvolvimento e provas físicas 10.1–10.6 concluídos nos cenários registrados; regressão final da API e do Electron aprovada no escopo de laboratório. Merge de código não equivale a implantação ou liberação comercial.

## Escopo entregue

| Etapa | Entrega | Evidência |
|---|---|---|
| 10.1 | Operadores explícitos, tickets de uso único, auditoria | Migration 030, fixture SQL e testes HTTP |
| 10.2 | Broker separado, guard de kernel, namespace WireGuard, socket Unix, WebSocket autenticado | Runtime descartável com Linux, WireGuard, Nginx/TLS, replay, recuperação e isolamento; atualização final para schema 034 a verificar |
| 10.3 | WinBox gerenciado, destino exclusivamente loopback, login nativo | LAB-FINAL, RouterOS 7.22.2; autenticação manual e recibos |
| 10.4 | SSH OpenSSH/PTY, pin RSA previamente verificado, login por senha ou chave pessoal | Migration 033; conexão física por chave e senha |
| 10.5 | Interface integrada, remoção de credenciais administrativas do inventário | 12 testes API/monitor; migrations 001–034 descartáveis; instalação física 034 validada |
| 10.6A | Revogação persistente e fechamento real | Sessões 11/12, WinBox 1,059 s e SSH 1,377 s entre revogação e recibo; sem SLA |
| 10.6B | Logout, quit e pin divergente | Sessões 15–18 encerradas; sessão SaaS do logout revogada; pin negativo 19 rejeitado antes da autenticação e logout da sessão de teste confirmado no Mint |

A arquitetura e histórico detalhados estão em [gateway administrativo](gateway-administrativo-etapa-10.md). O incidente TLS recuperado sem flexibilizar segurança consta em [manual de suporte](suporte-incidente-tls-certificado-revogado.md). Causa original da regressão TLS ainda desconhecida.

## Fluxo e fronteiras

Electron Main solicita ticket por JWT autenticado; alvo/protocolo são decididos no banco. Apenas hash SHA-256 do ticket é persistido; ticket expira em 60 s, uso único, vinculado ao ator e à sessão SaaS. API faz stream autenticado; broker acessa somente o alvo elegível na namespace, após conferir identidade do peer/rota e autorização. Guarda de kernel separada; API não recebe chave privada de manutenção, CA privada nem credencial humana. Limite de sessão 8 h, inatividade 15 min, verificação periódica. Revogação encerra conexões, e a liberação de IP fica cercada até recibo real de fechamento. Auditoria de transporte não é auditoria de comandos nem comprovação de login no RouterOS.

Migrations 030–034: autorização/tickets, cerca de ciclo de vida, revogação/recuperação offline, pin SSH e aposentadoria das senhas administrativas. Credenciais técnicas REST, chaves de manutenção e certificados permanecem separados. O laboratório físico contém zero linhas de senha administrativa e zero credenciais REST legadas a revisar; isto não é inventário de produção.

## Regra de merge 10.7

- Branch feature/administrative-gateway -> main, sem merge automático antes de receber as evidências finais dos dois repositórios.
- Executar deploy/gateway/final-regression.sh LAB-FINAL-3-4-REGRESSION no worktree de laboratório sem .env; testa arquivos *.test.js/mjs/cjs da suíte, PostgreSQL 16 descartável 001–034 e runtime descartável real (namespace, WG, firewall, TLS/WSS).
- Conferir recibos físicos 11,12,15–19, auditoria, proteção 034, ausência de claims/tickets válidos pendentes, operador reabilitado e monitoramento online recente. Consultas no banco físico exclusivamente leitura. PIDs dos serviços devem permanecer iguais.
- Desktop: suíte inteira dos testes, diff limpo, npm run dev, verificação do close tardio durante logout e abertura das páginas. Não repetir todas as provas físicas já aprovadas.
- Registrar SHAs, totais/skip justificados, marcadores e resultado visual antes de aprovar os PRs. Não aprovar se falha, divergência ou evidência ausente. Não apagar as branches antes de confirmar os merges.
- Nenhuma aplicação de migration em produção, reinício de produção, habilitação de flags, instalação de units, nem promoção de release físico automática.

## Pendências para produção/distribuição (fora do merge de laboratório)

1. Homologar script de provisionamento com novas regras WinBox e SSH por senha em novo RouterOS, incluindo desprovisionamento/limpeza real. Flags de provisionamento permanecem desligadas no lab implantado; não presumir que a correção manual de firewall se reproduziu automaticamente.
2. Generalizar escopo de operador/equipamento/tenant e autorização de capacidades: hoje a experiência física é limitada a LAB-FINAL (equipamento 3/reserva 4, operador 1). Não anunciar SaaS multi-tenant pronto.
3. Inventariar credenciais REST antigas em produção, migrar para contas técnicas, planejar rotação de credenciais humanas e retenção de backups/WAL. Expurgo lógico não é eliminação física de cópias.
4. Rever ameaça local: listener loopback TCP permite disputa do primeiro cliente; WinBox não possui pin independente no MKM, SSH possui. Login RouterOS continua necessário. Não presumir proteção contra estação comprometida.
5. Rever dependências, empacotamento, caminhos nativos, autenticação/IPC e observabilidade de produção; capacidade, latência e quotas reais. Proteger logs, segredos e certificados. Não prometer SLA pelas duas amostras de revogação.
6. Investigar recorrência de certificado revogado e distinguir erro TLS/auth/API de ausência de dados na tela Conexões. Preservar validação fail-closed.

A regressão final não foi executada na data de elaboração deste documento; resultados finais devem ser acrescentados antes do merge.

## Regressão 10.7 — primeira execução e retomada

VPS, HEAD 3de5c92c7a49c40d0fd366c6fa29556178ddc123,
logs privados /tmp/mkm-gateway-final.kUR91T: 73 arquivos de teste,
524 casos, 516 aprovados, zero falhas/cancelamentos, oito skips
(integrações opt-in, conforme log). PostgreSQL descartável confirmou
MIGRATIONS_001_034_OK, GATEWAY_LEGACY_CREDENTIALS_RETIRED_OK,
GATEWAY_AUTHORIZATION_POSTGRES_OK, GATEWAY_LIFECYCLE_FENCE_OK e
GATEWAY_REVOCATION_RECOVERY_OK. Runtime descartável avançou até
GATEWAY_RUNTIME_MIGRATIONS_OK e GATEWAY_RUNTIME_SOCKET_ACL_OK,
mas a API fixture WSS saiu antes do marcador de readiness.
Ainda não houve conferência final dos recibos físicos nesta rodada.

A revisão identificou incompatibilidade provável: final-regression.sh
usa umask 077; run-runtime.sh criava runtime/tests/gateway após
ajustar permissões da árvore runtime. O UID não privilegiado da
API não conseguiria atravessar diretórios 0700. O arquivo gerado
de configuração Nginx também ficava 0600 root. Correções
2ae6e3e e fa06ef9 explicitam permissões de arquivos não secretos
(0755 diretórios fixture, 0644 JS; config Nginx root:65532 0640),
preservam chave TLS 0640 e ACLs, e mostram diagnóstico de startup
no caso de nova falha. Causa precisa ainda depende de confirmação
na reexecução; não há alteração em código da API, dependências,
migrations ou infraestrutura ativa.

Modo --resume-runtime do instalador de regressão valida HEAD,
ancestralidade, allowlist estrita das mudanças e logs root-only
anteriores (contagens e marcadores). Reutiliza somente os resultados
Node/PostgreSQL já aprovados, executa integralmente o runtime
descartável e as verificações físicas de leitura restantes com
novo snapshot de PIDs. Não comprova PIDs durante o primeiro teste
interrompido; comprova durante a retomada. Merge continua bloqueado
até os marcadores finais e a regressão do desktop.

## Recibo final da API — 10/12/2026

Retomada na VPS, HEAD 8bc84361208f30c90bfdb9612e7695a5321ba967,
logs /tmp/mkm-gateway-final.7RMNtw. Reaproveitamento validado
dos resultados Node/PostgreSQL de 3de5c92 (516/524 aprovados,
0 falhas, 8 skips opt-in); runtime executado integralmente após
correção das permissões da fixture. Todos os nove marcadores
GATEWAY_RUNTIME_*_OK emitidos, incluindo WSS_NGINX, WIREGUARD_REPLAY,
REVOCATION, CRASH_RECOVERY, DECOMMISSION e PRIVILEGES_SHUTDOWN.
A correção da fixture resolveu a interrupção observada; nenhum
código funcional, dependência ou migration foi alterado.

Sete recibos físicos conferidos: 11/12 revoked, 15–19 closed.
Sessão 19 (pin SSH negativo) reclamada às 19:27:08.654453 UTC
e encerrada às 19:27:10.080556 UTC, com auditoria e sessão SaaS
do teste revogada. Sem claim/ticket válido pendente; constraint
034 validada, inventário sem valores administrativos, operador 1
habilitado. Monitoramento recente online e PIDs preservados
durante a retomada. Marcadores:
GATEWAY_FINAL_PHYSICAL_RECEIPTS_OK,
GATEWAY_FINAL_NEGATIVE_PIN_RECEIPT_OK,
GATEWAY_FINAL_SERVICES_UNCHANGED_OK,
GATEWAY_FINAL_API_STAGE_OK.

Regressão final da API aprovada dentro do escopo executado.
Oito skips continuam registrados, sem serem contabilizados
como aprovados. A integração na main permanece condicionada
à regressão final do Electron e aprovação dos dois PRs;
não houve merge nem implantação em produção.

## Encerramento da regressão conjunta

Mint: 97/97 testes aprovados, zero falhas/skips, Main e preload
compilados no modo dev, seis telas conferidas. Acesso restrito
Minha VPS coerente com a allowlist independente. Operador confirmou
que terminal:close não voltou a aparecer na verificação final
do logout. API: 516/524 casos aprovados, zero falhas, oito skips
opt-in, além das provas SQL/runtime e sete recibos físicos.
Total de 613 testes Node aprovados nos dois repositórios.
Comparação de 8bc8436 com b01762e mostrou apenas documentação
alterada desde a homologação da API. Critérios de merge de código
atendidos. Produção, distribuição e pendências de promoção
continuam fora do escopo; não habilitar flags automaticamente.
