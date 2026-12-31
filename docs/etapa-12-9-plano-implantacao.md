# Etapa 12.9 — plano de implantação e rollback (candidato)
Status: planejamento, **não autorizado para execução**. A conclusão 12.8.6
não libera automaticamente produção. Branch feature/stage-12-notifications.
Revisões de evidência real: API f13c045, Electron 6ea5fe3. Alteração de
teardown c92a17c sujeita à regressão final.

## 1. Critérios de entrada
- Evidência de regressão final API, notificações, PostgreSQL, relay
  descartável, systemd estático/transitório e Electron no mesmo conjunto
  de revisões, com skips condicionais identificados e zero falhas.
- Inventário somente leitura do host: serviço API, versão/schema do
  PostgreSQL, owner/roles, pg_hba/pg_ident efetivos, caminhos, Node,
  recursos, espaço, unidades e situação de monitoramento/backup.
- Confirmar backup recuperável em ambiente isolado antes de aplicar
  migrations; incluir DB, versões de código, configs/ACL, credenciais
  existentes e chaves do vault em backup cifrado separado. Não enviar
  arquivos ou segredos ao chat. RPO/RTO e janela acordados com operador.
- Revisar migrações faltantes a partir do schema real; nunca presumir
  que migrations 001–060 do laboratório já existem no host principal.
- Aprovação explícita do operador após apresentar diff e plano concreto.

## 2. Bloqueios e lacunas a fechar na 12.9
- REVIEWED_MODES=[] em workerProcess.js, REVIEWED=false no entrypoint
  enrollment; condição runtime-reviewed nas sete units; flags default 0.
  Não remover em bloco, não criar marcador antes de revisão e testes
  da composição de produção. Não usar o relay de laboratório em produção.
- O sysusers candidato lista seis contas, falta incluir mkm_notify_enroll
  em provisionamento revisado. API OS account precisa de associação
  exclusivamente ao grupo do broker; testar acesso Unix 0750/0660 e negação
  por usuários estranhos. Confirmar os sete usuários sem login e sem root.
- Electron notificationHandlers ainda bloqueia todo ambiente não lab
  e app empacotado. Criar contrato de liberação de produção explícito,
  verificar sessão, IPC, perfil, endpoint e ausência de credenciais no
  renderer; não reutilizar URL loopback de lab ou flags de lab.
- App principal usa três flags MKM_NOTIFICATION_API_ENABLED,
  MKM_NOTIFICATION_CONFIG_ENABLED, MKM_NOTIFICATION_ENROLLMENT_API_ENABLED.
  Validar o app completo e suas dependências na configuração real.
- Probe systemd transitório não é integração final systemd/peer/providers.
  Validar credenciais 0600, LoadCredential, usuários, RLS, recursos,
  socket local, saída HTTPS IPv4/IPv6, timeouts e monitoramento de journald.
- Verificar bot dedicado, sem webhook/outro consumidor; sender ativo,
  permissões mínimas Brevo e IPs de saída permitidos. Chaves de vault
  independentes e persistentes, política de rotação/recuperação; jamais
  reutilizar vault descartável ou sobrescrever chave de dados existentes.
- Limitações conhecidas: digest de cobertura registrada, send_empty=false,
  sem rebind de contato revogado, não exactly-once; WAN exige evidência
  verificada, políticas conservadoras. Revisar capacidade/CPU/RSS real.
  Entrega imediata 4/4 aprovada no lab; digest não forçado na última rodada,
  histórico visual por relato do operador, não captura independente.

## 3. Sequência de implantação a detalhar após inventário
1. Janela acordada, backup verificado, registrar versões/estado e rollback.
2. Ensaiar migrações/owner/grants/peer no clone da base atual. Verificar
   que grants não ampliam API e que roles não acessam outros DBs ou TCP.
3. Preparar diretórios e release isolado, dependências e units versionadas;
   instalar apenas mediante aprovação, serviços desabilitados, capture=false.
4. Provisionar contas/ACL/credenciais e testar identidades e preflight sem
   ligar captura. Validar configuração efetiva do PostgreSQL antes de reload.
5. Liberar gates em revisão separada; testar broker/poll, API de leitura,
   configuração e enrollment com conta de operador. Não enviar alertas
   a contatos não verificados/autorizados.
6. Validar workers por modo, limites, saúde, monitoramento e Electron.
   Captura permanece false até todos os componentes essenciais estarem prontos.
7. Ativar captura gradualmente com destinatários e equipamentos explicitamente
   autorizados. Não fazer backfill de incidentes históricos; observar
   transições, outbox, entregas, pausas e impacto no monitoramento.
8. Confirmar alertas e recuperação, persistência após restart, digest elegível
   e histórico; documentar resultados antes de ampliar escopo.

## 4. Critérios de interrupção e rollback
Interromper em qualquer perda de monitoramento, falha de migrations/ACL,
destinatário inesperado, exposição de segredo, identidade divergente,
fila sem progresso, falha persistente de provider ou pressão de recursos.
Antes de ativar, definir baselines e limiares a partir do host (não inventar).
- Conter: parar entrada de novas notificações com switch capture=false via
  DBA autorizado; desabilitar rotas de escrita/enrollment conforme necessidade.
- Parar publisher e workers/broker de modo controlado, aguardar operações
  em voo; em envio indevido, priorizar contenção do provedor. Não prometer
  retirar mensagens já aceitas. Registrar contagens e estados sanitizados.
- Preservar inbox/outbox, recibos, leases, provas e chaves; não apagar filas
  nem reenviar jobs ambíguos, não resetar buckets/offsets na produção.
- Reverter release e flags/units, ACL/peer/config conforme inventário e
  ensaio. Validar API, VPN, PostgreSQL e monitoramento original.
- Não executar downgrade/destruição de schema automaticamente. Backup
  restore é último recurso com decisão explícita e avaliação de writes
  posteriores/RPO; recuperar em isolamento antes de promover.
- Investigar e reconciliar pendências antes de reativar. Novo opt-in.

## 5. Entregáveis ainda necessários
Inventário real (somente leitura), relatório de lacunas, scripts específicos
de implantação/rollback revisados e ensaiados, decisão explícita de release,
verificação dos serviços definitivos. Este documento não é um script
executável e não afirma aprovação para produção.

## 12.9.1 — inventário inicial
GitHub consultado: API main 151e49e (migrations até 038), feature
c392dbf; Electron main e15dcce, feature f8ac499. Branch não prova
versão em execução: cutover anterior separou checkout/.env e release
via ExecStart/drop-in. Não presumir que o checkout atual seja runtime.
Regressão final 12.8.6 aprovada conforme documento de homologação.
Script deploy/notifications/inventory-primary.sh somente leitura,
executado no checkout de regressão, consulta systemd/proc apenas
metadados e entrypoint JS filtrado, recursos, owners/roles, migrations,
resumo HBA/ident, metadados de credenciais e backup, health local.
PostgreSQL fixo socket/5432/mikrotik_manager com BEGIN READ ONLY,
timeout curto e ambiente limpo. Nenhum dump, conteúdo .env, chave,
token, hashes de senha, endereço de equipamento ou usuário de app.
Não executar prepare/promote antigos: possuem pré-condições de outra
etapa. Inventário ainda não executado; diagnóstico e comparação com
requisitos ficam condicionados à saída do operador. Não prova backup
recuperável, nem ACL efetiva de cada worker, nem capacidade de produção.

### 12.9.1 — inventário concluído
Evidência operador: cda5454, 25s, MKM_STAGE12_9_1_INVENTORY_OK,
health HTTP 200. Ubuntu 24.04.5, kernel 6.8.0-155 x86_64, Node
26.13.1, 1 vCPU, RAM 1967 MiB (1485 disponíveis), swap 327/1023
MiB, disco 24 GiB disponíveis (35% utilizado), inodes 13%.
Capacidade inicial plausível para um equipamento; medir CPU/RSS,
swap ativa e latência após ativação, sem garantia de capacidade.
API/monitor ativos via /opt/mkm-primary-runtime/src/{app,monitor}.js;
runtime é symlink root:root, destino e revisão efetivos ainda não
identificados. WorkingDirectory /opt/mikrotik-manager/api, checkout
2d2fc92 limpo (branch feature/stage-12-notifications), .env 0600
mikrotik-api. Não atualizar esse checkout nem symlink às cegas.
Retenção timer ativo, serviço inativo entre execuções. Nginx, target,
hub e transporte primary ativos; lab API/monitor ativos. Broker
legado inativo; não presumir falha nem saúde do gateway primary.
Saída systemctl parcialmente paginada; usar --no-pager nas próximas
coletas. Não imprimir argv/env completos.
PostgreSQL 16.16, main 5432, lab 55432, ambos online. DB principal
52 MB, schema public e 33 tabelas sob mkm_primary_owner NOLOGIN.
API role mikrotik_manager sem superuser/CREATEROLE/CREATEDB/BYPASSRLS;
nenhuma associação retornada pelo filtro de membros. 38 migrations
exatas 001–038; faltam 039–060. 1 usuário, 1 equipamento, 1 monitor
habilitado; 5 conexões de 100 (inclui inventário). HBA/ident sem
erros de parsing, 1 regra peer primary e 11 mapas primary; nenhum
mapa/regra notification. Sem sete roles/contas OS notification,
units, socket, arquivos de credenciais, marker ou tabela de captura.
API OS account tem grupos suplementares primary no systemd;
preservar na inclusão futura do grupo broker.
Backups listados, mais recente 13/12/2026; não verificados nem
comprovadamente recuperáveis. archive_mode=off: não presumir PITR.
12.9.2 deve gerar backup atual consistente, preservar configurações,
segredos e runtime com acesso restrito, verificar restore isolado
sem acesso à rede, ensaiar somente 039–060 como owner e grants
revisados, sem alterar DB principal ou lab permanente. Registrar
destino real e hash/revisão do runtime, verificar integridade de
dados e compatibilidade antes de propor cutover. Não presumir
backup cifrado/offsite nem RPO/RTO acordados.
12.9.1 aprovada no escopo de inventário; nenhuma alteração de
produção, merge, migração ou instalação autorizada.

## 12.9.2 — backup e ensaio candidato
Script deploy/notifications/backup-rehearse-primary.sh: executa apenas
no checkout limpo de homologação. Exige base 001–038, owner esperado,
serviços ativos, health 200, margem de disco 5 GiB no backup e Docker.
Backup online lógico custom format com ownership/ACL e CREATE DATABASE,
arquivo tar do runtime resolvido, symlink, .env e configurações atuais,
manifesto SHA256. Pasta root 0700, arquivos 0600; conteúdo sensível
NÃO deve ser compartilhado. Não é backup cifrado/offsite nem recuperação
completa de cluster: roles para clone sem senhas/login/settings originais.
Preservar separadamente backup cifrado externo e definir RPO/RTO antes
do cutover. Dump consistente no seu snapshot; arquivos de configuração
não são snapshot atômico com DB. Não suspende writers.
Restore em PostgreSQL 16 Docker network none, sem binds/portas, limites
512 MiB e 0,60 CPU; preserva owner e ACL, recria roles sem login.
Aplica 039–060 como mkm_primary_owner, grants DBA intercalados na mesma
ordem homologada. Compara hashes de todas as 32 tabelas anteriores
(exceto ledger) e estado das sequências antes/depois no clone, sem
imprimir dados. Verifica ledger exato, RLS, roles NOLOGIN, capture=false,
filas vazias e contrato SQL API restrito. Não equivale a teste HTTP do
app completo, nem a comparação com snapshot independente do host.
Confirma schema/roles/PIDs/link/health originais ao final, remove clone,
mantém backup root-only para recuperação futura. Não toca cluster lab
55432, não inicia workers nem envia alertas. Logs locais podem conter
dados sensíveis em erros; enviar apenas marcadores/linha, não arquivos.
Execução pendente; não autoriza aplicação real. Backup novo no cutover
continua obrigatório, pois produção segue recebendo dados.

### 12.9.2 — retomada do primeiro ensaio
Operador confirmou manifesto 8/8 e MKM_PRIMARY_BACKUP_CREATED_OK
em cb7e33e. Falha linha 116 na criação das roles do clone, antes
 do restore e migrations; log ERROR syntax error at or near "f".
Causa identificada no gerador: format %s de boolean retorna t/f,
mas GRANT WITH ADMIN/INHERIT/SET exige TRUE/FALSE. Corrigido gerador
para novos backups; retomada valida pasta e manifesto original,
normaliza somente os tokens booleanos em cópia de SQL com gramática
restrita, mantém arquivos originais e cria subdiretório protegido de
ensaio. Nenhum novo dump ou tar no modo retomada. Revalida estado
principal e compara PIDs/link desde o início da retomada. Cursor de
consulta negativa API ajustado para 0 (NULL ocultava qualquer linha).
Ainda não homologado; backup existente não constitui restore aprovado.

### 12.9.2 — ensaio aprovado (31/12/2026)
Evidência fornecida pelo operador: revisão 411ff1a, duração 21s.
Backup original cb7e33e reaproveitado, manifesto SHA256 8/8 válido,
normalização de roles aprovada, restore com ownership/ACL concluído.
Migrations 039–060 (22/22) aplicadas exclusivamente no clone isolado.
Ledger final 001–060 exato; hashes das 32 tabelas originais (excluído
ledger) e estados das sequências iguais antes/depois. ACL/RLS,
sete roles NOLOGIN, captura desabilitada e filas vazias confirmadas.
Produção manteve 38 migrations, ausência de roles notification,
PIDs API/monitor e destino runtime inalterados desde início do ensaio,
timer ativo e health HTTP 200. Clone removido.
Marcadores confirmados: MKM_PRIMARY_BACKUP_REUSED_OK,
MKM_PRIMARY_CLONE_ROLES_NORMALIZED_OK, MKM_PRIMARY_BACKUP_RESTORED_OK,
MKM_PRIMARY_MIGRATIONS_039_060_OK, MKM_PRIMARY_EXISTING_DATA_UNCHANGED_OK,
MKM_PRIMARY_NOTIFICATION_ACL_CLONE_OK, MKM_PRIMARY_CAPTURE_DISABLED_OK,
MKM_PRIMARY_PRODUCTION_UNCHANGED_OK, MKM_PRIMARY_CLONE_REMOVED_OK,
MKM_STAGE12_9_2_REHEARSAL_OK.
Backup local protegido /root/mkm-backups/etapa12-preimplantacao.TZeP4C,
ensaio rehearsal.yX3eMi. Não publicar arquivos ou conteúdos.
Conclusão no escopo de backup lógico e atualização do clone. Não
constitui restore completo de cluster, teste de recuperação de
credenciais/arquivos de configuração, backup cifrado externo,
validação HTTP do app completo ou autorização de cutover.
Antes do cutover: novo backup consistente com janela de mudança,
preservar globals/credenciais de forma protegida, recuperação
verificada e RPO/RTO definidos com operador. Próxima etapa 12.9.3:
preparar provisionamento das sete identidades, grants/peer e seis
arquivos de credenciais; manter gates fechados e evitar qualquer
alteração de schema ou ativação sem revisão e autorização explícita.

## 12.9.3 — provisionamento inicial candidato
Separação deliberada em duas partes: (A) sete identidades OS e seis
credenciais permanentes, com configs desabilitadas; (B) roles/grants
e peer efetivos somente na janela de cutover após 039–060. Banco atual
038 não possui objetos-alvo; não criar roles parciais, editar HBA/IDENT
ou conceder grupo broker à API agora. Grant order já aprovado no clone.
Incluído mkm_notify_enroll no manifesto sysusers.
Script prepare-primary-identities.sh exige consentimento explícito,
checkout limpo, root, TTY, ausência de instalação anterior, base 038
e serviços/health atuais. Staging root 0700, inputs ocultos, vault
independente gerado localmente. Preflight externo somente leitura
antes de criar identidades; operador deve escolher credenciais de
produção dedicadas, sem outro poller/webhook. Não envia mensagens.
Cria sete contas system sem login/home, grupo privado e senha
bloqueada; publica arquivos root 0600 em /etc/mikrotik-manager/
notifications com flags 0 e sem runtime-reviewed. Valida que API
e todas as contas não leem diretamente as fontes; LoadCredential
será testado nas units definitivas. Nenhum segredo no Git ou stdout.
Não altera grupo atual API, DB, pg_hba/ident, serviços ou runtime.
Falhas após useradd podem deixar recursos parciais; não rerodar
às cegas nem apagar vault. Guardas contra sobreposição de arquivos.
A etapa ainda depende de execução e de preservação externa cifrada
das chaves permanentes. Antes do cutover: backup atualizado com
globals protegidos, teste de recuperação e RPO/RTO acordados.
A parte B permanece explicitamente pendente até janela autorizada.

### 12.9.3 A — identidades OS e credenciais aprovadas (31/12/2026)
Evidência operador: revisão 0bc1b33, duração 1m07s. Preflight
Telegram identidade e ausência de webhook, Brevo remetente ativo,
sete contas OS sem login, seis credenciais permanentes root-only,
sete configs desabilitadas, acesso direto negado à API e workers.
MKM_NOTIFICATION_IDENTITY_PREFLIGHT_OK,
MKM_NOTIFICATION_PROVIDER_PREFLIGHT_OK,
MKM_NOTIFICATION_PERMANENT_CREDENTIALS_VALIDATED_OK,
MKM_NOTIFICATION_SEVEN_OS_IDENTITIES_OK,
MKM_NOTIFICATION_DIRECT_SECRET_ACCESS_DENIED_OK,
MKM_NOTIFICATION_RUNTIME_GATES_CLOSED_OK,
MKM_NOTIFICATION_EXISTING_SERVICES_UNCHANGED_OK,
MKM_STAGE12_9_3_OS_CREDENTIALS_OK.
Banco permanece na migration 038; roles PostgreSQL, grants, peer
e acesso da API ao socket ainda pendentes (parte B, janela de cutover).
Não houve instalação de units, restart ou envio de mensagens.
Preflight de leitura não comprova exclusividade do polling nem envio
com configuração definitiva. Não repetir provisionamento nem regenerar
vault. Antes de ativar, preservar cópia cifrada externa das credenciais
e testar recuperação; acordar RPO/RTO e novo backup de cutover.
Próximo lote: preparar release/units e roteiro de cutover, mantendo
serviços desabilitados; aplicação das migrations e alterações de
ACL/HBA/IDENT somente com autorização explícita e backup verificado.

## 12.9.3 B / 12.9.4 — preparação de release (candidato)
Revisão main 151e49e versus feature afed061: além de notificações,
há alterações em monitoramento WAN e app.js. O runtime principal
é compartilhado; não trocar seu link nesta fase. Novo caminho
final candidato /opt/mkm-notification-runtime diretamente sob /opt
root-owned, evitando árvore da API potencialmente gravável pelo
usuário de serviço. Templates ajustados, gates de código e arquivos
mantidos. Script prepare-primary-release.sh gera candidato isolado
/opt/mkm-notification-stage.* com release de código versionado e
dependências copiadas do checkout homologado (npm ls; não equivale
a rebuild independente do lockfile). Plano root-only contém ordem
das 22 migrations e 9 fragments DBA na sequência do ensaio,
snapshots HBA/IDENT e propostas preservando regras antigas,
sete units não instaladas, manifesto SHA256 e revisão.
Verificação estática com caminho do release candidato. Sondas
systemd transitórias sequenciais usam sete identidades reais,
LoadCredential real e sandbox sem rede; verificam nomes, formato,
acesso direto negado e imports de runtime, sem logs de segredos,
DB ou mensagens. Não provam conexão peer ou envio definitivo.
Banco permanece 038, NOLOGIN roles ainda não criadas na produção,
HBA/IDENT e grupos não modificados, unidades finais não instaladas,
serviços e marker desativados. Não executar artefatos SQL do plano
manualmente. Próximo lote: definir RPO/RTO, backup externo cifrado
com recuperação verificada, roteiro executável de cutover e
rollback ensaiado, aprovação explícita. Preservar grupos existentes
da API via drop-in específico quando broker for ativado; não
conceder acesso a outros processos por alteração indiscriminada de
grupo global. A preparação ainda não é implantação.

### Correção LoadCredential ACL — preparação 12.9.4
Operador em 859e52f: release, SQL, peer, sete units estáticas e publisher
aprovados; sonda Telegram falhou. Diagnóstico real: UID serviço 973,
arquivo root:root 0440, ACL POSIX v2 USER_OBJ=r, USER(uid=973)=r,
GROUP_OBJ=0, MASK=r, OTHER=0. Bits de grupo representam máscara,
não acesso do grupo. Exceção estreita no leitor e sonda: somente
/run/credentials/*.service igual a CREDENTIALS_DIRECTORY, diretório
real root-owned sem escrita grupo/outros, arquivo regular root:root
0440, processo não root, ACL exata do UID efetivo (via Python isolado
e descritor já aberto). Não aceita ACL adicional, group read comum,
symlink ou caminho arbitrário. Helper ausente/erro => falha fechada.
Fontes /etc continuam 0600; não alterar permissões nem regenerar
vault. Teste comum 0440 continua negativo. Retomada cria novo stage
com código atualizado, reaproveita dependências do anterior apenas
após comparar lockfile e árvore com checkout; preserva stage anterior
sem manifesto completo. Reexecutar sete sondas e preflights.
Não instala serviços ou altera banco. Ainda pendente de homologação.

### 12.9.3 B / 12.9.4 — preparação homologada
Evidência fornecida pelo operador: revisão 8559ae7, duração 10s.
runtimeCredentials.test.js 4/4, zero falhas/skips, 127,399588 ms.
Reuso de dependências aprovado após comparação; release e plano SQL
(22 migrations e nove fragments DBA), peer e sete units verificadas.
Sete sondas transitórias com identidades reais PASS: publisher,
telegram, telegram-poll, email, digest, maintenance, enrollment.
MKM_NOTIFICATION_REAL_SYSTEMD_CREDENTIALS_OK,
MKM_NOTIFICATION_PRODUCTION_UNCHANGED_OK,
MKM_STAGE12_9_3B_12_9_4_PREPARATION_OK.
Candidato de referência /opt/mkm-notification-stage.uiZuxV,
manifesto plan/SHA256SUMS criado; verificar antes de qualquer uso.
ACL exclusiva real aceita, arquivos 0440 comuns e symlinks rejeitados.
Não houve envio, conexão peer produtiva, alteração do schema, instalação
das units definitivas ou abertura de gates. Parte B (roles/grants/peer
efetivos) e instalação final permanecem pendentes de cutover autorizado.
Próximo lote: backup externo cifrado e recuperação, RPO/RTO acordados,
roteiro executável de cutover/rollback ensaiado e aprovação explícita.
Não confundir sondas de credenciais com workers em produção.

## Ensaio de cutover atômico e recuperação cifrada (candidato)
Candidato 8559ae7 uiZuxV, manifesto verificado e HBA/IDENT sem drift.
Novo backup lógico online e tar de runtime/config, incluindo as seis
credenciais definitivas e candidato. Globals reais (inclusive hashes
de senha) guardados apenas em área root-only e pacote cifrado GPG
AES256 com senha independente fornecida no terminal; jamais importar
globals reais no clone. Verificar decifração pelo hash do tar integral;
cópia externa no Mint ainda depende do operador. Não enviar senha,
arquivos ou dados pelo chat. Backup não é snapshot físico do cluster,
não inclui bancos lab e não garante RPO 5min/RTO 30min. São metas,
não resultados: sem PITR/backup frequente RPO 5min não é garantido.
Gerador build-atomic-cutover.py exige ordem exata de 22 migrations e
9 grants, remove exclusivamente delimitadores externos revisados,
redefine role/search_path/timeouts entre arquivos, inclui ACL e
ledger antes de commit. Não conecta ao DB. Ensaio restaura dump
isolado; executa todos os passos e injeta erro antes do commit,
confirma rollback de schema/roles e hashes/seq originais, depois
executa commit e valida novamente. Nenhuma mudança produtiva.
Atenção: transação única mantém locks até commit; janela futura
deve suspender writers identificados, obter backup de corte,
e medir recuperação. Não automatizar downgrade ou restore
destrutivo sobre dados novos. A preparação não autoriza cutover.

### Ensaio de cutover atômico — aprovado
Evidência do operador: revisão 10037e4, duração total 2m03s.
Candidato uiZuxV verificado; manifesto original 8/8, backup lógico
atualizado e pacote GPG AES256.CFB gerado e conferido por decifração
e hash do tar integral. Restore isolado aprovado.
Falha proposital após os 31 passos e validação antes de COMMIT
atingida: rollback confirmou ledger 038, ausência das roles
notification e tabela de controle, hashes de 32 tabelas e estados
das sequências preservados. Segundo ensaio COMMIT aprovado: ledger
001–060, 22 migrations e nove grants, integridade, ACL e captura off.
Produção preservada e clone removido.
Marcadores MKM_CUTOVER_CANDIDATE_VERIFIED_OK,
MKM_CUTOVER_ENCRYPTED_BACKUP_VERIFIED_OK,
MKM_CUTOVER_ATOMIC_ROLLBACK_OK,
MKM_PRIMARY_MIGRATIONS_039_060_OK,
MKM_PRIMARY_EXISTING_DATA_UNCHANGED_OK,
MKM_PRIMARY_NOTIFICATION_ACL_CLONE_OK,
MKM_PRIMARY_CAPTURE_DISABLED_OK,
MKM_PRIMARY_PRODUCTION_UNCHANGED_OK,
MKM_PRIMARY_CLONE_REMOVED_OK,
MKM_STAGE12_ATOMIC_CUTOVER_REHEARSAL_OK.
Backup root-only /root/mkm-backups/etapa12-atomic.rugOEr.
Transferir apenas recovery.tar.gpg e recovery.tar.gpg.sha256 ao Mint,
via SSH autenticado, verificar checksum e decifração sem extrair
conteúdo. Não compartilhar segredo ou arquivo no chat. Cópia externa
ainda não comprovada. Ensaio não comprova restore integral de globals
ou configuração em nova VPS, RPO/RTO de desastre ou rollback após
COMMIT produtivo. Backup fresco na janela de corte obrigatório.
Próximo passo: confirmar cópia externa; preparar e revisar script
de instalação com gates fechados, isolamento peer, preservação do
runtime principal e recuperação não destrutiva após commit.

### Cópia externa cifrada — aprovada
Operador confirmou transferência via SCP para
~/Backups/MikrotikManager/etapa12 no Linux Mint, 9168 KB reportados
em 6s, checksum SHA256 SUCESSO, decifração GPG AES256.CFB sem erro,
MKM_EXTERNAL_ENCRYPTED_BACKUP_OK. Diretório 0700, arquivos 0600
conforme comando concluído. Nenhum conteúdo extraído para disco
durante a verificação. Senha não compartilhada.
Backup de referência externo aprovado; manter original e senha
separados. Não equivale a recuperação integral em nova VPS, nem
comprova RPO/RTO. Backup fresco na janela de mudança segue necessário.
Próximo lote: implementar e revisar instalação produtiva controlada
com gates fechados, sem substituir runtime principal, sem ativar
workers, com critérios de interrupção e recuperação após commit.

## Instalador produtivo 038–060 (candidato)
install-primary-infrastructure.sh CHECK faz apenas preflight, verifica
manifestos, SQL idêntico ao ensaio, credenciais idênticas às da cópia
externa, HBA/IDENT sem drift, serviços e ledger. Relata contagens de
conexões sem SQL ou segredos. APPLY-PRIMARY-038-060-DISABLED é modo
separado, exige autorização de janela; não executar até CHECK aprovado.
Para API/monitor/retention; qualquer cliente residual no DB principal
bloqueia sem matar conexões nem parar serviços técnicos/lab. Backup
fresco root-only com globals, runtime/config e dump; não é snapshot
atômico de todos os serviços nem cópia externa fresca. Reusa SQL
atômico ensaiado, verifica ACL, reinicia runtime anterior e verifica
health; compatibilidade funcional ampla ainda requer homologação.
Instala HBA/IDENT com roles NOLOGIN, valida parsing/reload e nega
conexão das sete identidades; teste peer positivo fica para LOGIN
controlado na ativação, não presumir sucesso agora. Instala runtime
e sete units sem enable/start, sem grupo broker, sem marker, captura
off. Antes do commit, falha tenta recuperar serviços originais apenas
se ledger 038 e ausência de roles forem confirmados. Após commit,
não restaura dump, não remove schema/roles automaticamente; preserva
estado e logs e exige revisão. Falha parcial na configuração ou units
não é rollback automático. RPO/RTO e DR integral não comprovados.

### Preflight do instalador produtivo — aprovado
Operador confirmou revisão f5c12e0, modo CHECK, duração 2s,
MKM_PRIMARY_INSTALL_PREFLIGHT_OK e MKM_PRIMARY_INSTALL_CHECK_ONLY_OK.
Três conexões client backend idle do login mikrotik_manager; origem
individual não identificada. Nenhuma alteração produtiva neste modo.
Na janela autorizada, após parar API/monitor/retention, qualquer
conexão residual bloqueia a aplicação; não matar sessões.
Próximo passo: autorização explícita de indisponibilidade planejada
e execução APPLY-PRIMARY-038-060-DISABLED com candidato uiZuxV e
ensaio etapa12-atomic.rugOEr. Backup fresco obrigatório; roles
NOLOGIN, captura off, units disabled e runtime principal preservado.
Preflight não equivale à homologação do modo APPLY; recuperação
após commit não automatizada e RPO/RTO ainda não comprovados.

### Interrupção precommit e correção do transporte
Operador em 6fcc4ef: preflight aprovado; quatro conexões idle API
e uma mkm_primary_monitor_transport. Linha 129 bloqueou cliente
residual após stop API/monitor/retention, antes do backup fresco e
SQL. MKM_PRIMARY_ORIGINAL_SCHEMA_CONFIRMED; tentativa de restart
original, health não comprovado nessa saída. Diretório gOyJl6
não é backup de corte válido. Revisão do gerador de units e script
monitor-transport confirma pool próprio no banco primary.
Novo instalador exige identidade do transporte, serviço ativo e
hub ativo; para apenas mkm-primary-monitor-transport.service após
API/monitor/retention, sem parar hub/target/WireGuard/lab. Reinicia
transporte antes de API/monitor; recuperação precommit verifica
health e atividade. Outros clientes residuais continuam bloqueando
e são relatados apenas por role/state/count; não matar sessões.
Verifica timestamp de ativação hub e PIDs lab ao final.
Causa específica do cliente residual ainda não identificada após
stop na execução anterior, portanto hipótese forte, não prova.
Correção pendente de execução. Nenhum schema downgrade automático.

### Instalação produtiva 038–060 — aprovada
Operador confirmou revisão 5d05c4e, APPLY-PRIMARY-038-060-DISABLED,
duração total 10s. Preflight com três conexões idle mikrotik_manager
e uma mkm_primary_monitor_transport. Quiescência aprovada após
parada controlada dos writers, sem terminar sessões à força.
Backup fresco /root/mkm-backups/etapa12-production-cutover.YdTxNL,
sete entradas SHA256 OK (runtime, dump, restore-list, globals,
config e HBA/IDENT). Commit atômico 038→060 aprovado.
Duas tentativas curl retornaram conexão recusada durante startup;
health posterior aprovado. Runtime principal preservado.
Sete roles NOLOGIN, regras peer instaladas e parsing/reload aprovado,
conexões negativas verificadas. Sete units disabled/inactive,
runtime definitivo /opt/mkm-notification-runtime instalado,
marker ausente, captura desativada. Hub e PIDs do lab preservados
pelas verificações do instalador. Marcadores:
MKM_PRIMARY_INSTALL_PREFLIGHT_OK,
MKM_PRIMARY_WRITERS_QUIESCED_OK,
MKM_PRIMARY_FRESH_CUTOVER_BACKUP_OK,
MKM_PRIMARY_ATOMIC_SCHEMA_060_OK,
MKM_PRIMARY_ORIGINAL_RUNTIME_HEALTH_OK,
MKM_PRIMARY_PEER_RULES_INSTALLED_NOLOGIN_OK,
MKM_PRIMARY_TRANSPORT_HUB_LAB_OK,
MKM_PRIMARY_SEVEN_DISABLED_UNITS_OK,
MKM_PRIMARY_EXISTING_SERVICES_HEALTH_OK,
MKM_STAGE12_PRIMARY_INFRASTRUCTURE_INSTALLED_OK.
12.9.3 e 12.9.4 instaladas; teste positivo peer, group do broker,
gates de código, integração runtime principal e Electron, ativação
e regressão funcional permanecem pendentes. Health não equivale a
regressão integral. Backup fresco local não é nova cópia externa;
preservar cópia cifrada anterior e planejar atualização externa.
Não repetir instalador 038→060. Não restaurar dump antigo
automaticamente. RPO/RTO e recuperação integral em nova VPS não
comprovados. Próximo lote: preparar integração de release principal,
Electron e testes de autenticação peer, sem ativação de alertas
até revisão e autorização.

## 12.9.5 B — promoção seletiva API/monitor/retention (candidato)
Decisão: não mover /opt/mkm-primary-runtime compartilhado por
transporte, gateway, provisionamento, manutenção e serviços técnicos.
Criar release root-owned /opt/mkm-primary-api-notifications-8559ae7
a partir do candidato uiZuxV validado, sem modificar o runtime
de notificações. Drop-ins 99-stage12-read.conf apenas para
mikrotik-api/monitor/retention, substituindo ExecStart conhecido;
preservar .env, grupos, flags administrativas, demais drop-ins.
API leitura=1, configuração=0, enrollment=0; validar flags efetivas,
cinco GET sem JWT 401 e oito writes ausentes 404. Acesso com sessão
real será homologado pelo Electron. SQL read-only ACL existente,
roles NOLOGIN, captura off e sete units disabled/inactive.
Validar dependências sob usuário real, health, PIDs do transporte
e lab, timestamp hub e link compartilhado preservados. Se falhar
após início da mudança, remover apenas drop-ins recém-criados e
restabelecer runtime antigo (schema 060 permanece); sem restore DB.
Release técnico antigo permanece por decisão de isolamento; não
afirmar atualização integral de todos os serviços técnicos.
Nenhuma mudança de credenciais, SQL DDL, configuração peer,
env de produção ou ativação. Script ainda não homologado.

## 12.9.5 C — homologação peer produtiva temporária (candidato)
test-primary-peer.sh TEST-PRIMARY-PEER-TEMPORARY verifica HBA/IDENT
instalados byte a byte contra candidato uiZuxV, ledger 060, sete
roles NOLOGIN sem senha/membership e gates fechados. Uma role de
cada vez LOGIN temporário, sessão real via runuser/psql Unix,
identidade/DB/porta/ACL, nega acesso a password_hash e settings,
matriz dos outros seis UIDs e API, DB postgres e TCP IPv4/IPv6.
IPv6 sem listener é distinguido de rejeição explícita HBA.
Volta NOLOGIN e confirma negação, ausência de sessões e estado
original. Nenhum worker, provider ou alteração de dados.
Unit transitória root com timeout, trap e ExecStopPost idempotente
para fechar role registrada antes de ALTER; logs root-only.
Falha de host/DB durante cleanup ainda pode deixar LOGIN temporário;
não alegar garantia contra crash, revisar journal pending-role e
NOLOGIN antes de prosseguir se falhar. Não altera HBA/IDENT,
grupos ou flags. Testes ainda não executados; agrupar com B/D/E.
