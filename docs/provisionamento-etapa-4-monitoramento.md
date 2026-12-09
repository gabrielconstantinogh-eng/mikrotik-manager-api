# Provisionamento — etapa 4: transporte interno do monitoramento

Base: d158c4b. Não implantado. Sem novas dependências NPM.

## Fluxo

Monitoring Engine (host, credenciais atuais) -> socket Unix local
-> broker REST no namespace mkm-vpn -> TCP 8443 no peer WireGuard
-> TLS fim a fim com RouterOS. O broker não termina TLS, não consulta
senhas nem interpreta HTTP. Sem veth, NAT, rotas gerais ou portas
HTTP públicas novas. Monitoramento legado continua direto.

Migration 011 adiciona equipments.provisioning_reservation_id,
único e nullable, FK RESTRICT. NULL é legado, independentemente
do IP. Vínculo só pode ser criado no INSERT interno, com IP exato
da reserva key_received, peer desejado presente/observado instalado
e pool habilitado; host/vínculo imutáveis depois. Cadastro manual
continua proibido de ocupar IP reservado. Nenhum endpoint público
aceita esse campo. O teste cria vínculo interno de laboratório,
não é implementação do fluxo final de ativação. A finalização
futura precisa comprovar handshake, TLS e REST antes do equipamento
ser disponibilizado, definir bootstrap restrito anterior ao vínculo
e transação/auditoria de ativação. Até lá não criar registros gerenciados
em produção: WinBox/SSH/diagnósticos desktop ainda usam rota legada.
A nova versão do monitor requer migration 011; não implantar sobre
schema anterior. Migrations 009–011 ainda não foram aplicadas na produção.

getMonitoringCredentials seleciona transporte a partir do vínculo
persistido. Configuração REST gerenciada exige 8443. A lista de
endpoints/proplist, autenticação Basic, CA local e validação TLS
mínima 1.2 permanecem no cliente REST. O hostname/SAN IP é o IP
do MikroTik, não o socket. Cada requisição isolada abre um túnel
novo, sem cache de sessão TLS nem fallback direto; erro local de
broker/config/autorização recebe código MONITOR_TRANSPORT_*,
fora da lista de erros offline do scheduler (api_error). Falha
de conexão TCP no peer é CONNECTION_ERROR, compatível com
classificação offline existente; não prova causa física. Timeout
de abertura 5s + timeout REST existente 10s; custos ainda não medidos.

## Broker e privilégios

Protocolo de abertura fechado, linha MKM1 <equipmentId> <IPv4>\n.
Sem campo porta, URL, destino DNS ou comando. Consulta SQL
parametrizada a cada conexão, exige equipamento vinculado,
host exato, settings habilitado/8443, reserva key_received,
peer desired present/observed installed, pool habilitado.
Retorna OK apenas após conexão TCP dentro do namespace. Erros
DENIED/UNAVAILABLE/CONNECT/BUSY. Limite 96 bytes na abertura,
128 sessões ativas, handshake 4s, vida máxima 30s. Piping
com backpressure, fechamento dos dois sockets. Nenhum payload
ou segredo registrado. Revogação/desabilitação barra novas
conexões imediatamente após commit; conexões já autorizadas
podem durar até o limite ou remoção do peer; não há revogação
ativa de streams nesta fase.

Socket /run/mkm-monitor-transport/rest.sock, diretório 0750
do serviço, socket 0660, grupo mikrotik-api conforme conta atual.
A fronteira local é o UID/grupo do serviço: qualquer processo
autorizado no grupo pode pedir TCP 8443 para equipamento elegível;
não é autorização individual por técnico, nem filtro HTTP dentro
do TLS. Não reutilizar esse protocolo para o gateway público.
Separar conta do monitor da API em revisão futura.
O broker não possui CAP_NET_ADMIN, não altera peers ou firewall.
Role mkm_monitor_transport separada, somente SELECT nas colunas
necessárias, script DBA monitor-transport-role.sql após migration 011.
Revisar grants PUBLIC, memberships, regras pg_hba/peer e acesso a
outros bancos antes de produção. Sem senha compartilhada com API.
Template systemd usa namespace dedicado, conta separada, filesystem
protegido, reinício em falha, limites iniciais 128 MiB/50% CPU.
Não instalar nem ativar agora. Flag MKM_MONITOR_TRANSPORT_ENABLED=0
no exemplo; habilitar no monitor e broker apenas após homologação,
definir socket e identidade DB. Não modificar configuração legada.

## Testes

Cinco testes novos em tests/wireguard/monitorTransport.test.js:
protocolo, SQL/autorização, seleção legado/isolado, falhas sem fallback
e TLS real (SAN IP correto, SAN incorreto, CA não confiável,
credenciais, negação e flag desligada).
Reutiliza e amplia wireguardRuntime.test.js em laboratório isolado.
Aplica migrations 001–011 e roles, cria dois peers, verifica os
handshakes e regras nftables anteriores, valida vínculo e
immutabilidade, inicia servidor HTTPS de teste no primeiro cliente,
executa broker real no hub, seleciona credenciais pelo repositório,
executa getIdentity/collectResources do monitor no namespace externo,
confirma CPU=7 no PostgreSQL, nega novas conexões após desabilitação
e revogação, restaura peer remanescente. Fixture TLS usa certificado
temporário com SAN IP e senha fictícia; decrypt injetado no teste,
não é teste de criptografia em repouso. O servidor é stub Linux,
não RouterOS; role DB real, auth local trust do container descartável,
processos de teste root em namespace descartável, não systemd real.
Sem acesso ao banco ou WireGuard operacional.

Comandos focados (22 testes esperados):
    node --test --test-concurrency=1 tests/wireguard/monitorTransport.test.js tests/integrations/routeros/routerosRestClient.test.js tests/monitoring/configuration/monitoringRepository.test.js

Depois, no mesmo laboratório descartável PostgreSQL 16/socket
da etapa 3, executar:
    bash scripts/test-wireguard-runtime.sh /tmp/mkm-runtime.XXXXXX/socket

Esperado 1/1 integrado. Requer openssl, nft, ip, wg, unshare,
ping, flock, mount, Docker e Node/npm. Não definir flags runtime no
host. Nenhum teste novo executado pelo assistente; aguardar logs.
Suíte completa passa a ter 326 declarações de teste se necessária
na consolidação. Não repetir todas as etapas anteriores agora.

## Pendências

Homologação focada, correções se necessárias. Serviço systemd real,
peer auth da conta Linux, limites/boot e desempenho seguem
pendentes. Próxima fase: certificados TLS e bootstrap RouterOS
com prova de posse, depois assistente e gateway remoto.

## Homologação observada — 08/12/2026 (BRT)

Revisão 8b31b3a executada pelo desenvolvedor na VPS em worktree
descartável. Testes focados sequenciais; PostgreSQL 16 em Docker,
sem rede (--network none), socket Unix, autenticação local trust
exclusiva do laboratório. Runtime em namespaces de montagem e rede
isolados, conforme procedimento da etapa 3.

| Indicador | Testes focados | Runtime integrado |
|---|---:|---:|
| Testes | 22 | 1 |
| Aprovados | 22 | 1 |
| Falhas | 0 | 0 |
| Cancelados | 0 | 0 |
| Ignorados | 0 | 0 |
| Duração (ms) | 652,620234 | 27142,941607 |

23/23 aprovados nesta rodada. Sete testes de regressão REST, dez
do repositório de monitoramento, cinco novos de Monitor Transport e
runtime ampliado. Teste TLS real: 173,990955 ms; runtime:
26954,532641 ms de teste. Suíte completa de 326 declarações não
executada nesta rodada, conforme estratégia de homologação focada.

As asserções do runtime confirmaram migrations 001–011, roles SQL,
dois handshakes WireGuard, isolamento nftables, vínculo interno
imutável, HTTPS com SAN IP, seleção de transporte pelo repositório,
consulta de identidade e coletor de recursos real. O banco confirmou
uma métrica cpu_load=7 para o equipamento de laboratório. Novas
conexões foram negadas após desabilitação do monitoramento e
revogação solicitada; recriação do hub restaurou apenas o peer
remanescente. Testes focados confirmaram rejeição de SAN incorreto,
CA não confiável, destino não autorizado, indisponibilidade e
ausência de fallback direto. O REST de laboratório é stub Linux;
a senha é fictícia e decrypt é injetado, não teste de criptografia
em repouso ou de RouterOS físico.

Quatro mensagens "ping: sendmsg: Destination address required"
precederam a aprovação do runtime, como na etapa 3. Compatíveis
com aprendizado inicial de endpoint; o log não permite atribuição
individual. Handshakes e asserções de conectividade/isolamento
passaram. Aviso npm de install-scripts argon2 sem falha; autenticação
real da API não avaliada. Rotina de limpeza alcançada, tempo total
informado de 34s. Não houve verificação independente da limpeza
ou da saúde operacional posterior. Fonte: saída do desenvolvedor.

Etapa 4 homologada no escopo do laboratório. Não implantar ainda:
unidades systemd, peer auth da conta Linux, permissões efetivas,
reboot, escala, RouterOS real, emissão de certificados, bootstrap
e gateway seguem pendentes. A revogação bloqueia novas conexões,
não encerra ativamente todos os streams já autorizados.
Próximo marco: gerenciamento automático de certificados TLS,
com CA protegida, emissão vinculada à reserva/IP, validação de
CSR e prova de posse, ciclo de renovação/revogação e homologação
RouterOS antes de disponibilizar script de ativação.
