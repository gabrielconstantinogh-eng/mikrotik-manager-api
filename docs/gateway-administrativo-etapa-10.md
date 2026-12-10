# Etapa 10.1 — Fundação do gateway administrativo

Incremento após o merge 6827b1c. Apenas plano de controle, sem exposição de portas,
mudanças no RouterOS, serviço gateway ou rotas HTTP. Nenhuma implantação automática.

- Migration 030: allowlist de operadores inicialmente vazia; validação conjunta do usuário,
  sessão autenticada, equipamento ativo, reserva, pool e estado observado do peer.
- Destino fixo por protocolo (8291 WinBox / 22 SSH), derivado exclusivamente da reserva.
  SSH exige fingerprint de host cadastrado; nenhuma chave privada de manutenção é lida.
- Ticket aleatório de 256 bits; somente SHA-256 persistido, validade 60 s, resgate único
  e vinculado à sessão original. Bloqueio por reserva compartilhado com o ciclo de vida.
- Duração máxima inicial de 8 h. Recibos de emissão, resgate e encerramento, sem segredos.
  O estado live revalida autorização; desprovisionamento pendente já impede novos resgates.
- Funções SECURITY DEFINER revogadas de PUBLIC. Futuras grants separadas para API e
  transporte; nenhum acesso concedido nesta migration. Tabelas não são expostas.
- Recibos conservam IDs históricos sem impedir purga de inventário ou sessões de autenticação.

## Testes

```bash
node --test tests/gateway/*.test.js
bash tests/gateway/run-postgres.sh
```

O segundo comando cria um container PostgreSQL 16 descartável sem rede externa,
sem porta publicada, sem bind mount e sem ler .env; aplica 001–030, executa fixture
transacional e remove container/volume anônimo no encerramento. Pode baixar a imagem
se ausente. MKM_GATEWAY_TEST_PG_IMAGE permite indicar outra imagem PostgreSQL confiável
compatível. Não usar banco de produção nem o lab existente para esta fixture.

## Limites e próximos incrementos

A decisão SQL não prova identidade no kernel nem encerramento de um socket. Nenhum
ticket abre conexão ainda. O transporte deverá verificar o peer real e a rota exclusiva,
revalidar autorização periodicamente, fechar na primeira negação/falha, impedir
reutilização de IP com sessões antigas e confirmar encerramento antes da liberação.
Implementar controle de concorrência/quotas, expurgo de tickets expirados, reconciliação
de sessões órfãs, revogação persistente e irrevogável mesmo se operador for reabilitado,
auditoria de conexão efetiva, timeout de inatividade (proposta de 15 min) e credenciais
administrativas distintas. O recibo de resgate não significa login no RouterOS.
Testes de corrida concorrente e de transporte real serão necessários. A migration e a fixture foram homologadas na VPS: MIGRATIONS_001_030_OK e
GATEWAY_AUTHORIZATION_POSTGRES_OK; quatro testes Node aprovados.

## Incremento HTTP — emissão autenticada

Rota POST /gateway/tickets, habilitada exclusivamente quando PROVISIONING_ENABLED=1
e MKM_ADMIN_GATEWAY_ENABLED=1. Manter a segunda flag ausente/desligada até homologar
o transporte. Corpo JSON estrito: equipmentId como string decimal canônica e protocol
winbox ou ssh. Identidade vem de sub/sid do JWT autenticado, não do corpo. Limite
inicial: dez pedidos por minuto por usuário, corpo até 1024 bytes. Resposta 201 com
id, ticket e expiresAt; Cache-Control: no-store. Resposta 403 para alvo ou operador
inelegível, 400 para corpo inválido e 503 para erro interno, sem diagnóstico sensível.
O serviço encaminha apenas o digest para a função SQL. Não há rota pública de
resgate nem de proxy TCP nesta entrega.

Arquivos de grants em deploy/gateway separados por API e transporte. DBA deve usar
roles distintas, não proprietárias do schema, sem privilégios herdados que quebrem
a separação. Não executar grants nesta homologação de rotas. Não habilitar flag,
não cadastrar operadores em banco ativo e não reiniciar serviços nesta entrega.

Testes Node usam Fastify inject, JWT real de fixture e pool simulado; não atestam
conexão HTTP com a VPS, quotas distribuídas ou integração com o transporte.
A próxima fase implementará o broker isolado, a prova de identidade no kernel
e o gerenciamento real de conexões, com fechamento em caso de falha.

## Homologação HTTP — 10.1

VPS, worktree isolado, Node 26.13.1: npm ci concluído, zero vulnerabilidades
reportadas, 9/9 testes Node aprovados e git diff --check sem saída. Aviso de
install scripts do argon2 não foi erro nos testes do gateway; não autorizar
scripts de instalação automaticamente. A rota segue desativada.
Etapa 10.1 concluída no escopo inicial do plano de controle.

## Etapa 10.2 — núcleo do broker privado

O protocolo Unix interno MKM1 aceita somente identificadores canônicos de
usuário e sessão, obtidos pelo frontend confiável, e ticket de uso único.
Não contém endereço ou porta arbitrária. Repositório do transporte calcula
hash antes do resgate e verifica destino, protocolo, chave pública WireGuard,
fingerprint SSH quando aplicável e prazo. O destino fica restrito ao pool
10.10.0.4–254 e portas 8291/22.

O broker exige injeção explícita do repositório, verificador do peer e dialer.
Sem configuração padrão que permita acesso à rede. Valida antes e depois
do connect, e somente então responde OK seguido de newline e transmite bytes.
O cliente precisa aguardar o OK antes de enviar dados. Fecha os dois sockets
em erro, negação, alteração de peer, inatividade, prazo máximo ou parada.
O encerramento é registrado por função SQL restrita; resgate que termina
depois da desconexão também recebe tentativa de encerramento, sem dial.
Limites iniciais por processo: 16 slots, handshake 5 s, rechecagem 2 s,
timeout da rechecagem 2,5 s, inatividade de tráfego 15 min e até 8 h.
Slots incluem resgates/recibos pendentes. Inatividade mede bytes, não ação humana.

Os testes utilizam sockets Unix temporários e eco binário local, repositório
e verificador simulados; não usam IP do roteador, namespace existente ou
banco ativo. Execute node --test tests/gateway/*.test.js (18 testes esperados).
Não executar alterações nftables, grants, migrations ou instalação de units.
Não há listener de produção, rota WSS ou autenticação RouterOS neste incremento.

Próximo: guardião do kernel e verificação do /32 exclusivo com identidade do
hub, runtime não privilegiado com socket Unix protegido, timeout real de
consulta ao PostgreSQL e estratégia de revogação que serialize encerramento
com reutilização do IP. A verificação periódica não elimina sozinha a janela
de corrida nem substitui a sincronização com o reconciliador. Recibos podem
falhar ou ficar órfãos após crash/erro de banco; reconciliação obrigatória
antes de habilitar tráfego real. O broker de teste não constitui uma prova de
isolamento ou autorização real em RouterOS. A futura conexão SSH deverá
verificar o fingerprint no handshake SSH de fato.

### Homologação do núcleo

Node 26.13.1, VPS: 18/18 testes aprovados, nenhum ignorado, git diff --check
sem saída, commit 8a7460d. Sockets Unix temporários; sem conexão real ao RouterOS.

### Guardião do kernel

gatewayKernelGuard.js reaproveita parsePeers, validação de chave/endereço e
overlaps do agente WireGuard. Verifica a identidade do namespace (dev/inode
comparados ao handle independente), interface WireGuard única mkm-hub,
chave pública esperada do hub antes e depois da inspeção, /32 exclusivo do
peer vinculado à reserva, ausência de prefixos concorrentes e rota IPv4
sem gateway/next-hop alternativo, com origem 10.10.0.1 e saída mkm-hub.
Comandos absolutos, somente wg show interfaces/public-key/allowed-ips e
ip -j -4 route get; timeout individual 900 ms, sem dump de chaves privadas.
Erros de execução ou parsing negam acesso. Não usa sudo nem altera o kernel.

Seis testes unitários e um opt-in de kernel real. Para homologar, no worktree:

```bash
node --test tests/gateway/*.test.js
unshare --net -- env MKM_GATEWAY_KERNEL_TEST=1 node --test tests/gateway/gatewayKernel.integration.test.js
```

O segundo teste exige root e um namespace novo contendo somente lo; compara
com o namespace de PID 1 antes de criar objetos. Usa chaves descartáveis,
interface mkm-hub local ao novo namespace e rotas de teste, sem endpoints
WireGuard nem comunicação com roteadores. Não executar com opt-in no hub ativo.
Resultado esperado: 24 aprovados e 1 ignorado na suite normal, seguido de
GATEWAY_KERNEL_IDENTITY_OK e 1 aprovado na suite opt-in.

Limites: inspeção é amostragem, não prova contínua de identidade. Ainda não
há serviço de inspeção privilegiada separado, runtime systemd, coordenação
atômica com desprovisionamento e reutilização do IP, verificação do caminho
real de sockets por UID/política de roteamento, nem integração com frontend
autenticado. O futuro runtime deve usar identidade de namespace independente
e assegurar que o guardião e o dialer tenham a mesma visão da rota; não deve
dar CAP_NET_ADMIN ao broker que processa tráfego não confiável. O teste root
não prova permissões do runtime. Nada instalado ou habilitado nesta entrega.

### Homologação do guardião

VPS, Node 26.13.1, commit 18079f5: 24 testes aprovados, um opt-in
ignorado na suite normal; execução separada com unshare --net aprovou
1/1 e GATEWAY_KERNEL_IDENTITY_OK. git diff --check sem saída. O kernel
descartável comprovou identidade, prefixo sobreposto, troca de peer no
mesmo IP e rota bloqueada. Não houve tráfego administrativo real.

### Separação de privilégios — protocolo e unidades de inspeção

O broker futuro terá UID/GID mkm_gateway_transport e nenhuma capability.
O guardião terá UID/GID próprio mkm_gateway_guard, CAP_NET_ADMIN como
única capability e NoNewPrivileges=yes. A unidade de inspeção recusa root,
UID efetivo divergente ou capabilities inesperadas. Confere namespace por
handle independente antes de aceitar operação. Não recebe credenciais de
banco, tickets, JWT nem acesso às chaves de manutenção. A capability é
poderosa mesmo sem comandos de alteração na aplicação: o código e a
configuração instalados devem ser root-owned e não graváveis pelos serviços.

Socket activation Accept=yes em /run/mkm-gateway-guard.sock, root:
mkm_gateway_transport, modo 0660. Apenas o grupo dedicado deve acessar
esse socket. Protocolo MKM-GUARD1 host chave-publica seguido de newline;
uma consulta limitada a 128 bytes por conexão e resposta OK/DENIED,
sem diagnósticos ou listagem de peers. Cliente exige metadados do socket
e falha fechada em erro ou timeout. A inspeção mantém comandos fixos de
leitura. Serviço não abre conexões IP; AF_UNIX/AF_NETLINK apenas. Limite
16 instâncias, tempo máximo de runtime 6 s. O timeout inicial do cliente
é 2,2 s; deverá ser conciliado com o orçamento de revalidação do broker
e as medições de carga antes da ativação.

Unidades e guard.env.example são propostas de deploy, não instaladas.
A flag MKM_GATEWAY_GUARD_ENABLED permanece 0 por padrão. O módulo cliente
ainda não é conectado ao broker de runtime. Não criar usuários Linux, copiar
units, habilitar sockets, alterar nftables, banco ou namespace nesta entrega.

Testes: node --test tests/gateway/*.test.js. Esperados 32 aprovados,
um opt-in ignorado e zero falhas. Testes do protocolo usam streams e
sockets Unix temporários no mesmo processo, com verificador simulado.
A execução separada do guardião em systemd, permissões efetivas,
roteamento sob UID do broker e reconciliação de sessões/reutilização do IP
continuam pendentes. Não habilitar tráfego real até homologar esses pontos.

### Homologação do protocolo do guardião

VPS, Node 26.13.1, commit 05b7210: 32 aprovados, um opt-in de kernel
ignorado e nenhuma falha; git diff --check sem saída. Permissões reais
systemd ainda não homologadas. Sem instalações em ambiente ativo.

### Barreira persistente de ciclo de vida — migration 031

O bloqueio de reserva 704008 continua sendo compartilhado entre emissão,
resgate, enqueue de desprovisionamento e ciclo de vida. A migration 031
mantém os critérios existentes de finalização da migration 025 e adiciona
mkm_gateway_unclosed: qualquer sessão resgatada (claimed_at preenchido)
sem ended_at impede finalizar isolamento ou liberar o endereço. O worker
recebe waiting no caminho normal, sem alterar o contrato HTTP. Trigger
defensivo impede atualização de isolated_at/released_at enquanto houver
essa barreira. A remoção do peer e revogação de credenciais continuam
possíveis durante isolating, sem liberação do IP. Ao solicitar
desprovisionamento, tickets ainda não resgatados são invalidados com
recibo de auditoria; não se cria recibo fictício de sessão resgatada.

O broker aguarda os eventos close dos dois sockets locais antes de
chamar mkm_gateway_end e só conclui close() após drenar resgates e
tentativas de recibo pendentes. O supervisor deverá impor limite de
shutdown; se ocorrer crash, indisponibilidade do banco ou recibo perdido,
a reserva permanece bloqueada até reconciliação confiável. Prazo expirado,
logout, processo ausente e observação de peer ausente não são substitutos
do encerramento. O recibo atesta fechamento local por transporte confiável,
não logout no RouterOS, nem esvaziamento de todos os pacotes na rede.
O acesso SQL do transporte deve continuar restrito e o dono do banco é
considerado confiável. A barreira depende do fluxo de claim autorizado;
não impede alterações fora do sistema por administrador root/DBA.

Homologação proposta: 34 aprovados + 1 opt-in ignorado na suite Node,
seguida de MIGRATIONS_001_031_OK, GATEWAY_AUTHORIZATION_POSTGRES_OK e
GATEWAY_LIFECYCLE_FENCE_OK no PostgreSQL descartável. A fixture SQL
simula observação de kernel e recibos, testa duas sessões resgatadas,
expiração/logout, invalidação de ticket pendente, espera da fila,
bloqueio de liberação direta e archive/purge após ambos os recibos.
O teste Node atrasa o evento close local e verifica drenagem de recibos.
Não há prova integrada de encerramento com kernel e PostgreSQL reais
em uma única execução, nem teste concorrente multi-conexão nesta entrega.

Próximo: runtime do broker não privilegiado, integração com o guardião,
reconciliação segura de órfãos, revogação persistente de operadores e
homologação integrada. Não ativar serviços ou tráfego administrativo real
antes desses pontos. Nenhuma alteração ao banco ativo nesta entrega.

### Homologação da barreira

VPS, Node 26.13.1: 34 aprovados, zero falhas, um opt-in ignorado.
Migration 031 aplicada em PostgreSQL descartável. A fixture inicial falhou
por delimitador SQL incorreto; corrigida no commit 670ef75, com reforço
da expiração do prazo de sessão. Nova execução confirmou
MIGRATIONS_001_031_OK, GATEWAY_AUTHORIZATION_POSTGRES_OK e
GATEWAY_LIFECYCLE_FENCE_OK. Nenhuma mudança no banco ativo.

### Runtime do broker (preparação)

scripts/administrative-gateway.js conecta repositório SQL, broker e cliente
do guardião; exige opt-in explícito MKM_GATEWAY_RUNTIME_ENABLED=1,
namespace independente, UID não root e todas as máscaras de capabilities
zeradas, NoNewPrivileges, socket do guardião root:grupo do transporte
e socket de entrada root-owned 0660 recebido via systemd (um fd, nome
gateway). O socket de entrada pertence ao grupo separado
mkm_gateway_frontend, reservado ao futuro frontend confiável. Não
adicionar usuários humanos a esse grupo, nem conceder acesso a clientes
externos ao protocolo que transporta sub/sid.

Banco via socket /run/postgresql, role mkm_gateway_transport, peer auth
a configurar pelo DBA, nome/porta explícitos; sem senha ou URL.
Startup verifica identidade, presença da migration 031, EXECUTE das
funções claim/live/end e ausência de EXECUTE issue e privilégios diretos
nas tabelas gateway. Não equivale a auditoria integral de roles herdadas,
ACLs de colunas, grants em outras tabelas ou pg_hba. Pool de 4 conexões,
timeout de conexão/statement 1,2 s e query_timeout 1,8 s; falha ambígua
de claim pode deixar recibo órfão e não autoriza liberação de IP.
Não conceder privilégios extras ou usar role proprietária do banco.

A rede é validada também sob UID do broker (ip route get IPv4 com
ipproto tcp e dport autorizada); o dial usa IPv4 numérico, bind de origem
10.10.0.1 e porta fixa do protocolo. Guardião independente confirma
identidade WireGuard. O teste de rota ainda não contempla todos os casos
de policy routing por origem/porta de origem nem verifica firewall real.
A unidade systemd usa namespace dedicada, AF_UNIX/AF_INET/AF_NETLINK,
capabilities vazias e filtro IPAddressAllow 10.10.0.0/24 com deny geral.
Confirmar suporte efetivo do filtro no host; não depender só dele.
O timeout inicial de estabelecimento do runtime sobe de 5 para 10 s e
o de rechecagem de 2,5 para 5 s para acomodar consultas SQL, inspeção de
rota e chamada Unix; cadência continua 2 s. Esses limites devem ser
medidos em carga. O broker tenta drenar no shutdown; TimeoutStopSec=20s,
KillMode=control-group, Restart=no. Falha de recibo solicita parada;
socket activation pode disparar novamente após saída, logo Restart=no
não constitui trava persistente. Não habilitar antes da reconciliação.

Novos arquivos de serviço/socket e broker.env.example, flag 0 por padrão.
Não instalar units, criar usuários, aplicar grants ou abrir portas ainda.
Sem frontend WSS, sem autenticação no RouterOS, sem verificação SSH
criptográfica em handshake. Testes de runtime usam configuração simulada,
injeção de guardião/dialer/rota e execução desabilitada do script;
não atestam execução com systemd ou banco/kernel reais juntos.
Suite esperada: 40 aprovados, um opt-in ignorado. Próximo incremento:
reconciliação de órfãos e revogação persistente, depois homologação
integrada em ambiente descartável e revisão de privilégios efetivos.

### Homologação unitária do runtime

VPS, Node 26.13.1, commit 9576332: 40 aprovados, zero falhas, um opt-in
de kernel ignorado. git diff --check sem saída. Não constitui teste
integrado com units instaladas.

### Migration 032 — revogação e recuperação offline

Revogação lógica (revoked_at) não equivale ao fechamento físico (ended_at).
Triggers transacionais em operadores, usuários e sessões de login invalidam
tickets pendentes e marcam sessões resgatadas como revogadas, conservando
a barreira 031. Reabilitar o operador ou usuário não reativa uma sessão
marcada. Logout, remoção da autorização ou alteração inválida de validade
também revogam. Refresh normal de uma sessão ainda válida não revoga.
Emissão/resgate passam a bloquear as linhas de usuário, sessão e operador
antes da reserva, impedindo que uma alteração concorrente de autorização
passe despercebida pelo trigger. Deadlocks/timeouts devem falhar fechados;
testes multi-conexão e carga ainda pendentes.

A inicialização do broker singleton exige mkm_gateway_start_allowed()
verdadeiro. Qualquer sessão resgatada ainda sem fechamento impede iniciar.
Essa consulta não é mecanismo de eleição distribuída: somente um broker
por banco e deployment controlado pelo systemd. A role de transporte recebe
apenas EXECUTE adicional nessa função, não nas funções de recuperação.

Recuperação deliberadamente manual, exclusiva do DBA confiável:
1. Identificar banco e deployment corretos. Desabilitar e impedir reativação
   do socket e do serviço do broker; impedir novos pedidos pelo frontend.
2. Confirmar que o cgroup de todos os processos do broker está vazio e que
   os sockets administrativos anteriores foram encerrados no Linux.
   Não aceitar apenas PID ausente, prazo expirado ou peer ausente.
3. DBA bloquear login da role mkm_gateway_transport (NOLOGIN), terminar
   conexões residuais e verificar ausência de membros capazes de SET ROLE,
   transações preparadas e outras formas de acesso ao transporte. Manter
   o ambiente offline durante toda a operação.
4. Revisar IDs explícitos de sessões resgatadas sem ended_at e registrar
   evidências operacionais. Apenas após a verificação independente, usar
   mkm_gateway_recover_offline(bigint[],text) com confirmação literal
   BROKER_STOPPED_SOCKETS_CLOSED. Lotes de 1 a 64 IDs únicos. Rejeita
   role LOGIN, backend ativo, membros da role, transações preparadas,
   IDs inexistentes ou já encerrados. Operação atômica e auditada com
   gateway.session_recovered e database_actor. Não conceder EXECUTE à
   API, transporte ou automação. A confirmação é uma atestação humana
   confiável, não prova automática do estado do kernel.
5. Confirmar ausência de sessões resgatadas sem fechamento antes de
   restabelecer permissões e serviço em implantação revisada. O fluxo
   normal de desprovisionamento ainda verifica isolamento e demais
   requisitos; a recuperação não libera endereço diretamente.

Não executar a recuperação no ambiente ativo nesta etapa. As funções
não são instaladas fora do container descartável nesta homologação.
Suite esperada: 40 Node aprovados + 1 opt-in ignorado; PostgreSQL
001–032, GATEWAY_AUTHORIZATION_POSTGRES_OK,
GATEWAY_LIFECYCLE_FENCE_OK e GATEWAY_REVOCATION_RECOVERY_OK.
O teste SQL simula a atestação offline; não comprova fechamento do
cgroup, ausência de conexões em outro host, ou reinício real do serviço.
A estratégia privilegia segurança e pode exigir intervenção do DBA
após falha. A próxima entrega deve integrar os processos reais em lab
descartável, medir timeouts e validar privilégios efetivos.

### Homologação da migration 032

VPS, Node 26.13.1, commit a941795: 40 aprovados, zero falhas,
um opt-in de kernel ignorado. PostgreSQL descartável confirmou
MIGRATIONS_001_032_OK, GATEWAY_AUTHORIZATION_POSTGRES_OK,
GATEWAY_LIFECYCLE_FENCE_OK e GATEWAY_REVOCATION_RECOVERY_OK.
Nenhuma alteração no ambiente ativo.

### Homologação integrada — laboratório descartável

Executar como root no worktree isolado, sem .env e com dependências Node
já instaladas:

```bash
bash tests/gateway/run-runtime.sh
git diff --check
```

O runner usa PostgreSQL 16 em container sem rede, sem porta publicada,
com socket Unix em diretório temporário exclusivo. A autenticação peer
mapeia root/postgres ao DBA do container e nobody (UID 65534) à role
mkm_gateway_transport. Não altera pg_hba, pg_ident ou roles da VPS.
Aplica migrations 001–032; carrega fixture com chave pública WireGuard
real, sem credenciais reais. Usa UIDs/GIDs numéricos 65532 (frontend),
65533 (guardião) e 65534 (broker) somente nos processos descartáveis,
sem criar usuários Linux. Código/dependências são copiados para runtime
temporário legível, não gravável pelos serviços. Exige Docker local,
psql, Python 3, iproute2, WireGuard, nftables, setpriv, unshare e
permissão de criar namespaces e executar CAP_NET_ADMIN.

unshare cria namespaces de mount e rede privados; a fixture recusa
namespace do PID 1 e rede não vazia. /run privado em tmpfs recebe
somente o socket PostgreSQL do container, sockets do gateway e handle
da namespace. Duas interfaces WireGuard usam chaves efêmeras e endpoints
loopback em namespace descartável, peer em segunda namespace e eco TCP
binário em 8291; aplica isolation.nft somente no hub de teste. Nenhuma
conexão com MikroTik real ou rede externa. O runner remove processos,
container/volume e diretório temporário; timeout externo de 150 s com
limite adicional de 10 s para encerramento forçado.

Cenários esperados:
- GATEWAY_RUNTIME_MIGRATIONS_OK
- GATEWAY_RUNTIME_SOCKET_ACL_OK (DAC Linux real com grupos separados)
- GATEWAY_RUNTIME_WIREGUARD_REPLAY_OK (resgate concorrente do mesmo
  ticket, exatamente um vencedor e tráfego binário pelo WireGuard)
- GATEWAY_RUNTIME_REVOCATION_OK (disable/enable sem reativar sessão)
- GATEWAY_RUNTIME_CRASH_RECOVERY_OK (SIGKILL, sockets TCP anteriores
  fechados, reinício recusado, role NOLOGIN/sem backends, recuperação
  auditada pelo DBA, novo processo autorizado)
- GATEWAY_RUNTIME_DECOMMISSION_OK (conexão encerrada, remoção real do
  peer, observação registrada e purge com IP liberado)
- GATEWAY_RUNTIME_PRIVILEGES_SHUTDOWN_OK (UID/capabilities reais do
  broker, guardião executado separadamente, parada normal)
- GATEWAY_RUNTIME_LAB_OK

O laboratório executa os scripts reais do broker e guardião. Simula
apenas a passagem de descritores e ativação de socket do systemd por
um supervisor de teste, usa setpriv para privilégios efetivos, emite
tickets com role SQL de fixture (não via HTTP) e atua como worker
confiável na remoção do peer. Não é teste do PID 1/systemd, das unidades
instaladas, de cgroup/BPF, WSS, autenticação RouterOS, WinBox real ou
SSH host-key. As unidades definitivas ainda precisam de homologação
efetiva em implantação isolada; manter flags desligadas e não promover
para produção. Resultado integrado ainda pendente de execução na VPS.

### Fechamento da Etapa 10.2 — laboratório

VPS, worktree isolado, commit cc030db: todos os oito marcadores
GATEWAY_RUNTIME_* esperados foram emitidos, incluindo GATEWAY_RUNTIME_LAB_OK;
git diff --check sem saída. Homologados os executáveis reais, PostgreSQL
com peer auth, ACLs e capabilities reais, TCP binário sobre WireGuard,
resgate concorrente, revogação persistente, SIGKILL/recuperação, purge e
desligamento. Etapa 10.2 encerrada no escopo de desenvolvimento/laboratório.
Units systemd efetivas, filtros cgroup/BPF, credenciais administrativas,
frontend externo, hardware RouterOS e promoção continuam pendentes.
Nenhuma instalação no ambiente ativo autorizada.

## Etapa 10.3 — WinBox: fronteira do frontend

Preservar o WinBox nativo e o caminho direto exclusivamente para legado;
equipamentos provisionados devem usar túnel local temporário no Electron,
frontend autenticado HTTPS/WSS e socket Unix do broker. Não devolver
credenciais de manutenção ou reativar o endpoint de credenciais legadas
para equipamentos gerenciados. Credencial administrativa RouterOS será
tratada separadamente; a porta local não equivale a autenticação RouterOS.

gatewayFrontend.js implementa a abertura do canal interno para o futuro
frontend confiável. Recebe sub/sid exclusivamente do contexto de autenticação
verificado e ticket canônico; não aceita endereço/porta de destino externo.
Exige socket root-owned 0660 e grupo efetivo/suplementar autorizado. Aguarda
OK newline do broker com timeout de 12 s; preserva bytes binários recebidos
junto ao ACK; nega erro, desconexão ou cancelamento sem repetir resgate.
O chamador assume o socket pausado após sucesso e deve destruí-lo ao
fechar a conexão externa. O módulo não autentica JWT por si só e não deve
ser exposto diretamente. Não existe endpoint externo nem alteração no
desktop neste incremento; nenhum serviço ou flag habilitado.

Cinco novos testes em Unix sockets temporários e metadados simulados;
suite esperada 45 aprovados e um opt-in ignorado. Próximo: frontend
WebSocket autenticado, com biblioteca mantida e lockfile revisado,
limites de frames/backpressure, cancelamento e shutdown bidirecionais,
Nginx em lab; túnel Electron em loopback e autenticação WinBox distinta
das credenciais de manutenção. O canal de dados comum pode transportar
WinBox e SSH de acordo com o protocolo vinculado ao ticket no banco;
não inferir protocolo a partir de endereço solicitado pelo cliente.

### Homologação da fronteira privada

VPS, Node 26.13.1, commit e9194a6: 45 testes aprovados, zero falhas,
um opt-in de kernel ignorado. git diff --check sem saída.

### Endpoint WebSocket de transporte

GET /gateway/stream com upgrade WebSocket, subprotocolo mkm-gateway-v1,
Authorization: Bearer (JWT) e X-MKM-Gateway-Ticket (ticket canônico).
Sem credenciais em URL/query string, cookies ou Origin de navegador.
O cliente será o processo principal do Electron. A identidade vem do
JWT validado por app.authenticate (inclui sessão ativa no PostgreSQL).
O ticket passa ao broker somente após autenticação; SQL continua
vinculando ator/sessão, reserva e protocolo. O caminho GET comum não
oferece transporte HTTP. Nenhum destino fornecido pelo cliente é usado.

Após resgate e conexão no broker, o servidor envia um único frame texto
READY. O cliente deve aguardar esse frame para transmitir; o tráfego
seguinte é exclusivamente binário. Limite de mensagem 64 KiB, buffer
de escrita 256 KiB, compressão desabilitada, limite por processo 16
conexões, rate limit 10 upgrades/minuto por ator autenticado, ping/pong
de 30 s, pausa e retomada por backpressure e fechamento em ambos os
lados. Cancelamento durante a abertura aborta a conexão Unix. Não há
retry automático. Shutdown encerra WebSockets e upstreams.

Dependências fixadas @fastify/websocket 11.3.7 e ws 8.23.0, lockfile
atualizado com metadados e integridades de lockfile público, ainda
sujeito à validação npm ci e npm audit contra o registro na VPS.
Não atualizar dependências existentes sem necessidade. O plugin é
registrado antes das rotas e somente quando PROVISIONING_ENABLED,
MKM_ADMIN_GATEWAY_ENABLED e MKM_GATEWAY_STREAM_ENABLED forem 1.
Flags continuam desabilitadas; não reiniciar API ativa. Nenhuma
migration, grant, configuração Nginx ou unidade instalada é alterada.

Seis testes novos com Fastify/JWT e WebSocket reais em loopback, mock
do frontend e servidor eco TCP descartável. Cobrem autenticação,
restrições de upgrade, bytes binários, cancelamento, limites, negação
e encerramento. Esperados 51 aprovados + 1 opt-in ignorado.
Não demonstram TLS/WSS efetivo, Nginx, operação com broker/RouterOS
real, testes de carga/backpressure sob saturação ou credenciais humanas.
Próximo: integrar caminho externo em laboratório e implementar
túnel loopback no Electron, preservando acesso legado. Antes de
expor rota, revisar configuração de logs e TLS, grupo do socket,
limites de conexões no proxy e permissões do serviço.

### Homologação WebSocket e túnel local

API na VPS, commit 63ca9b0: npm ci (103 pacotes), npm audit sem
vulnerabilidades reportadas, 51 aprovados e um opt-in ignorado.
Electron no Linux Mint, commit ea539ff: 7/7 aprovados em loopback,
npm ci --ignore-scripts concluído; 13 vulnerabilidades reportadas
pelo desktop em revisão separada. Nenhum build/implantação.

### Homologação HTTPS/WSS com proxy real em laboratório

O runner integrado existente passa a incluir Nginx real, sem carregar
configuração do host e sem iniciar units systemd. Em mount/netns
descartáveis usa 127.0.0.1:14443 para TLS e 127.0.0.1:13001 para
Fastify. Certificado autoassinado efêmero com SAN IP; cliente exige
validação TLS, rejeita certificado sem âncora e confia apenas no
certificado de teste. Não modificar trust store. Nginx sem acesso
log, compressão WebSocket desabilitada na API; config dedicada
com caminhos temporários e locations exatas. API e proxy de fixture
usam UID 1/GID 65532 sem capabilities; role de fixture PostgreSQL
via peer auth (daemon), grants de colunas de autenticação e emissão
de ticket, sem claim. São processos de teste, não uma proposta de
compartilhamento de UID/grupo para produção.

runtime-wss.js registra as rotas reais gatewayRoutes e gatewayStreamRoutes
com hook de JWT e sessão SQL equivalente ao app, em Fastify mínimo.
Não inicia app.js completo. Emite ticket via HTTPS, envia JWT/ticket em
headers de upgrade, aguarda READY, testa eco binário de 48 kB através do
broker real e WireGuard e verifica recibo fechado. Testa também TLS
não confiável e JWT inválido. Novo marcador GATEWAY_RUNTIME_WSS_NGINX_OK
além dos oito marcadores anteriores. O teste integrado passa a exigir
nginx instalado na VPS (não instalar automaticamente). Cliente é Node/ws,
não o WinBox ou Electron real; ainda não demonstra integração entre
desktop e VPS nem instalação systemd, autenticação RouterOS ou carga.
Executar bash tests/gateway/run-runtime.sh no worktree sem .env.
Nenhuma mudança no Nginx ativo, banco real, certificados ou firewall.

### Homologação HTTPS/WSS e próxima validação física

VPS, commit b22cead, execução do runner integrado: todos os nove
marcadores esperados emitidos, incluindo GATEWAY_RUNTIME_WSS_NGINX_OK
e GATEWAY_RUNTIME_LAB_OK; git diff --check sem saída. TLS e proxy
Nginx reais no namespace descartável, rotas reais da API mínima,
broker, PostgreSQL, guardião e WireGuard comprovados. Não houve
alteração em serviços ativos. Units definitivas e integração
Electron/RouterOS reais permanecem pendentes.

Desktop: sete testes de túnel aprovados. npm audit --omit=dev
reportou zero vulnerabilidades; 13 alertas no conjunto completo
de dependências exigem revisão da cadeia de desenvolvimento/build.

Próxima validação física: separar autorização do gateway da
autenticação no RouterOS. Primeiro teste com login manual na UI
do WinBox usando conta humana de teste, distinta de mkm-maintenance,
sem senha em argv e sem recuperar credenciais legadas. A criação,
grupo, restrição de origem e remoção dessa conta deverão ser revisadas
no roteador de laboratório antes da execução. Não usar a chave de
manutenção para autenticação humana. Credenciais individuais
temporárias automatizadas, verificação de identidade do processo
local e controle IPC seguem como pendências antes da promoção.
O recibo de conexão do gateway não prova sucesso do login RouterOS.

### Preparação da homologação física

Desktop commit baf8d36: 12/12 testes do túnel e launcher passaram.
Integração IPC experimental em desenvolvimento, opt-in explícito,
somente LAB-FINAL (ID 3, a confirmar reserva 4). Não abrir acesso
de produção nem reutilizar credencial de manutenção.

tests/gateway/physical-preflight.sh faz descoberta somente leitura na
VPS: metadados de serviços, listeners, containers (sem variáveis),
namespace e rota do LAB-FINAL, teste TCP de 8291 quando nc disponível,
consulta read-only ao banco específico mkm_routeros_lab na porta
55432 via peer local, migrations, associação do equipamento/reserva,
roles e métodos de autenticação local. Não lê arquivos .env, chaves
privadas ou senhas, não modifica banco, serviço, firewall ou roteador.
Se PostgreSQL não estiver no socket local, reporta indisponibilidade
e permite identificar o runtime real pelas informações anteriores.
A saída será usada para preparar uma instalação controlada exclusiva
do laboratório; não aplicar migrations nem grants às cegas. A prova
de transporte TCP não autentica RouterOS. Login manual de teste
e restrições de origem serão revisados antes de conectar.

### Resultado do preflight físico

VPS, commit 9786952: GATEWAY_PHYSICAL_PREFLIGHT_COMPLETE e
LAB_DB_PREFLIGHT_OK. Serviço mkm-lab-api.service, usuário/grupo
mkm_lab_api, runtime /opt/mkm-routeros-lab, env próprio, listener
127.0.0.1:3001; PostgreSQL mkm_routeros_lab via socket local
porta 55432, dono postgres, migrations até 029. API principal
continua ativa e separada. Role de transporte ainda não cadastrada.
pg_hba local aceita roles específicas via peer e rejeita demais.
Equipamento 3 LAB-FINAL vinculado à reserva 4, 10.10.0.4,
key_received. Namespace mkm-vpn e rota via mkm-hub com prefsrc
10.10.0.1 confirmadas. Porém LAB_WINBOX_TCP_NOT_REACHABLE.
Uma rota existente não comprova handshake ou serviço remoto ativo.
O ruleset versionado isolation.nft já prevê saída TCP 8291, mas
não foi confirmado o ruleset efetivo do kernel nesta execução.
Antes de instalar gateway, confirmar conectividade de referência
TCP 8443/22, status atual do peer, serviço WinBox e regras input/raw
do RouterOS. Não abrir WAN, não adicionar regras genéricas nem
alterar serviços preexistentes sem inspeção. Nenhuma alteração no
banco ou ambiente ativo. Implantação futura deve restringir alvo e
protocolo da primeira prova física ao LAB-FINAL/WinBox no servidor,
não depender apenas da restrição IPC do desktop.

### WinBox: correção de firewall e integração ao provisionamento

Homologação física preliminar, reserva 4 (LAB-FINAL): TCP 22 e 8443
responderam pelo hub, 8291 expirou. O ruleset efetivo do hub já
permitia os três destinos; o RouterOS tinha WinBox habilitado na
porta 8291, mas a regra input drop da wg-mkm (mkm-bootstrap-4)
bloqueava WinBox. A primeira tentativa manual com find composto
em place-before falhou com "no such item". Inserção manual antes
da regra numerada 6 funcionou; a exceção mkm-gateway-winbox-4
apareceu imediatamente acima do drop e nc TCP 8291 retornou sucesso.
Não houve alteração no firewall da VPS, WAN, acesso legado, usuário
de manutenção ou serviço WinBox. TCP alcançável não é login real.

Novo módulo routerWinboxFirewall.js: tag por reserva, regra input
accept somente wg-mkm, origem 10.10.0.1/32, destino IP reservado/32,
TCP 8291. O gerador usa place-before=[:pick [/ip firewall filter
find] 0], padrão já empregado pelo bootstrap REST/SSH. Não depende
de numeração manual. Em entrega completa, etapa WINBOX_SETUP depois
da entrega REST/SSH e antes de REST_REPORT, com tratamento de erro
existente que desabilita a interface e impede conclusão. Preflight
recusa serviço WinBox desabilitado/porta não padrão e regras
gerenciadas WinBox preexistentes; reconsulta imediatamente antes
de inserir. Não sobrescreve a configuração do serviço, não habilita
WinBox desabilitado, não muda lista de endereços do serviço, não
cria conta administrativa e não abre a WAN. Uma restrição adicional
no serviço ou no firewall raw ainda pode impedir conectividade;
não se presume prontidão WinBox apenas pela geração do script.

A regra só entra nos novos .rsc quando TODAS as flags do ambiente
forem 1: PROVISIONING_ENABLED, MKM_ADMIN_GATEWAY_ENABLED,
MKM_GATEWAY_STREAM_ENABLED, MKM_BOOTSTRAP_DELIVERY_ENABLED e
MKM_GATEWAY_WINBOX_PROVISIONING_ENABLED. A última é nova e permanece
ausente/desligada até a implantação controlada. O script de teste
6A sem entrega REST continua sem regra WinBox. Não reimportar scripts
de provisionamento em equipamentos ativos.

Cleanup reconhece a tag mkm-gateway-winbox-ID da própria reserva
mesmo com flags desabilitadas. Depois de verificar identidade WG,
valida cardinalidade, chain, action, interface, origem, protocolo,
porta e destino em relação ao endereço /32 marcado da interface.
Recusa conflito; após desabilitar WG remove apenas o item identificado.
A remoção física continua assistida pelo mecanismo de cleanup já
existente, após isolamento central confirmado; não desabilita WinBox
preexistente nem remove regras legadas.

### Atualização assistida de reservas já provisionadas

scripts/export-winbox-firewall-update.js recebe JSON por stdin
exclusivamente com id (string), host (IPv4 do pool) e public_key
(chave pública WireGuard do roteador). Não precisa de .env, não
conecta ao banco ou à rede, não usa chaves privadas ou credenciais
de manutenção. Operador confiável deve obter a identidade do
inventário atual, não de dados fornecidos pelo navegador.

Exemplo exclusivo para LAB-FINAL em ambiente de laboratório,
após backup do roteador e revisão do estado atual, na VPS:

```bash
set -o pipefail
umask 077
runuser -u postgres -- psql -XAtq -w -h /run/postgresql -p 55432 \
  -d mkm_routeros_lab -v ON_ERROR_STOP=1 -c "
SELECT jsonb_build_object('id',r.id::text,'host',host(r.address),'public_key',r.public_key)
FROM public.provisioning_reservations r
JOIN public.provisioning_activations a ON a.reservation_id=r.id
JOIN public.equipments e ON e.id=a.equipment_id AND e.provisioning_reservation_id=r.id
JOIN public.provisioning_wireguard_peers w ON w.reservation_id=r.id
JOIN public.provisioning_address_pool p ON p.address=r.address
WHERE r.id=4 AND e.id=3 AND e.host=host(r.address) AND r.state='key_received'
AND p.enabled AND w.desired_state='present' AND w.observed_state='installed'
AND w.error_code IS NULL
AND NOT EXISTS(SELECT 1 FROM public.provisioning_decommission d WHERE d.reservation_id=r.id)
AND NOT EXISTS(SELECT 1 FROM public.provisioning_lifecycle l WHERE l.reservation_id=r.id)
" | node scripts/export-winbox-firewall-update.js > /tmp/mkm-winbox-reserva4.rsc
```

O .rsc deve ser revisado e importado somente por acesso administrativo
local ao roteador correspondente, após backup. A chave pública é
comparada à interface WG, junto com tag da reserva e IP /32. Se a
regra da própria reserva já existe com campos centrais esperados,
ativa e antes do drop identificado, não altera nada. Duplicidade,
identidade divergente ou ordem inválida exige revisão; não move,
sobrescreve ou remove regras do operador. Essa verificação não é
uma comparação de todos os matchers possíveis nem uma auditoria
integral do firewall; regras adicionais podem afetar o alcance.
Não é atualização remota automática nem worker de frota. LAB-FINAL
já recebeu a exceção manual e não precisa repetir o procedimento
para continuar o teste do gateway.

Seis testes novos verificam geração, flags, ordem, identidade,
limpeza e exportador, além da regressão existente. Não simulam
execução do interpretador RouterOS nem importação física. A regra
manual foi homologada por nc; a nova geração e cleanup precisam
de homologação no RouterOS antes de liberar a flag. Sem migration
nova, dependência nova, mudança em produção ou implantação nesta
rodada.

### Regressão do firewall e preparação da implantação

VPS, commit 9939bdb: 58 testes, 55 aprovados, zero falhas,
3 opt-ins ignorados, incluindo seis novos testes do gerador WinBox,
git diff --check sem saída. Não equivale à importação física de novo
.rsc ou à execução do cleanup. LAB-FINAL já tem regra manual testada.
Flag automática continua desligada.

### Implantação física — fase 1 (banco)

deploy/gateway/physical-lab-db.sh LAB-FINAL-3-4 é um instalador
restrito ao banco mkm_routeros_lab, socket local porta 55432,
executado por root no worktree sem .env. Confirma serviço/usuário
mkm-lab-api, vínculo equipamento 3/reserva 4, peer observado
instalado, ausência de ciclo de vida/desprovisionamento e TCP 8291.
Recusa estado inicial diferente de migrations 001–029, role
transport preexistente ou owner/perfil de API inesperado.
Não executar na produção.

Primeiro cria backup pg_dump custom em diretório root-only
/root/mkm-gateway-lab-backup.*, lista pg_restore e SHA256SUMS.
A listagem verifica legibilidade do catálogo, não um restore
integral. Não compartilhar dump (contém dados sensíveis).
Aplica 030–032 em uma transação única com lock_timeout 5 s,
statement_timeout 60 s por instrução e lock na tabela migrations.
Retira delimitadores BEGIN/COMMIT dos arquivos somente após
verificá-los. Em erro SQL, rollback de toda a transação.
Não repetir cegamente se a transação já foi concluída.

Adiciona CHECK local gateway_physical_lab_scope limitando qualquer
recibo de sessão a equipment_id=3, reservation_id=4, protocol=winbox.
É uma restrição de laboratório, NÃO migration universal; remover
somente em futura promoção revisada. Um pedido elegível fora do
escopo poderá retornar erro genérico de emissão em vez de 403.
Cria role PostgreSQL mkm_gateway_transport NOLOGIN, sem herança,
sem privilégios administrativos. Grant de emissão só a mkm_lab_api,
claim/live/end/start_allowed só ao transporte; verifica separação
e retira grants diretos default nas novas tabelas/sequence.
Verifica alvo elegível sem exibir chave, startup sem sessões órfãs,
allowlist vazia e role ainda NOLOGIN. Nenhum operador habilitado,
nenhum pg_hba alterado, nenhuma unit instalada ou reiniciada.
A criação de role é global ao cluster PostgreSQL do lab, não
uma role Linux. Alterações de HBA, runtime e ativação da role
serão etapa seguinte, após revisar o caminho HBA efetivo e ID
de usuário escolhido pelo operador. Não autorizar todos os usuários.
Scripts ainda não executados no ambiente ativo; somente migrations
individuais homologadas no laboratório descartável anteriormente.

### Resultado da fase 1 e implantação física — fase 2 (transporte)

VPS, commit 5e0c4f8: GATEWAY_LAB_DB_BACKUP_OK,
GATEWAY_LAB_MIGRATIONS_030_032_OK, GATEWAY_LAB_SCOPE_GRANTS_OK,
GATEWAY_LAB_DB_STAGE_OK. Backup /root/mkm-gateway-lab-backup.B8Uaz9.
Cluster PostgreSQL 16/mkm_lab, HBA /etc/postgresql/16/mkm_lab/pg_hba.conf,
config /etc/postgresql/16/mkm_lab/postgresql.conf, usuário ativo ID 1.
Operadores ainda vazios; nenhuma autorização implícita.

deploy/gateway/physical-lab-transport.sh LAB-FINAL-3-4 instala
somente transporte. Recusa conflito de arquivos, units, sockets
e identidades Linux, role inesperada, migrations incorretas,
escopo ausente, sessão ou operador preexistente, hub/API lab inativos.
Copia somente código/deps do worktree sem .env, root-owned e não
gravável por grupos/terceiros, para /opt/mikrotik-manager/gateway-runtime.
Cria usuários Linux mkm_gateway_transport e mkm_gateway_guard sem
home/shell, grupo mkm_gateway_frontend, sem adicionar permanentemente
o usuário da API ao grupo. Configs root-only em
/etc/mikrotik-manager/gateway, apenas chave PÚBLICA do hub obtida
do namespace existente, banco/porta/flags. Não copia segredos do lab.

Faz backup do HBA específico do cluster, acrescenta exclusivamente
local mkm_routeros_lab mkm_gateway_transport peer, valida regras
e solicita reload desse cluster via pg_reload_conf(), sem restart.
Habilita LOGIN apenas para a role de transporte existente e verifica
peer auth real. Instala as quatro units versionadas, restringe a
allowlist IP do broker a 10.10.0.4/32 via drop-in de laboratório,
verifica sintaxe, daemon-reload e inicia sockets, sem enable no boot.
Guardião com CAP_NET_ADMIN restrita, broker sem capabilities.
Verifica metadados dos sockets, guard real com peer correto e
negação para chave do hub, ativa broker com handshake inválido
sob UID da API e grupo frontend temporário (sem ticket).
Confirma processo/namespace/NoNewPrivs/capabilities e ausência
de sessões/operadores, saúde da API lab. Esse teste não abre
sessão WinBox real, não prova comportamento cgroup/BPF em carga,
não é instalação da API atualizada. A negação intencional do guard
pode aparecer como instância systemd com exit 1, esperado.
Em falha, tenta parar units/sockets, voltar role NOLOGIN e restaurar
HBA a partir do backup, mantendo arquivos/contas novos inativos
para diagnóstico. Não repetir cegamente; rollback é best effort,
não desfaz migrations da fase 1. Nenhuma alteração na API principal,
Nginx, RouterOS, flags da API ou autorização do operador.
A próxima fase atualizará exclusivamente mkm-lab-api e autorizará
explicitamente o ID de operador confirmado após revisar o serviço.

### Fase 2 — correção e retomada após falha do probe

Execução física do commit 66fba61: backup de HBA em
/root/mkm-gateway-transport-backup.4yENaN, peer auth aprovado.
Probe Node 26 como mkm_gateway_transport falhou em
ERR_INVALID_PACKAGE_CONFIG, ao tentar ler package.json do cwd
privado /opt/mkm-etapa10-api.1Q0kWX. Falhou antes de consultar
o guardião; não demonstra falha do guardião ou do WireGuard.
Trap de reversão executado, pg_reload_conf retornou t. Estado
resultante ainda precisa ser verificado.

Correção: probes Node executados a partir de /, com importação
absoluta do runtime. Verifica leitura do package.json instalado
com ambas as contas de serviço antes de alterar HBA; não amplia
permissões do worktree ou de diretórios existentes. Erro informa
número de linha, sem imprimir comando. Novo modo --resume exige
backup original root-only, HBA igual ao backup, role NOLOGIN,
escopo lab, ausência de sessões/operadores, units paradas, sockets
ausentes, contas/grupos esperados, código/dependências instalados
idênticos ao worktree, ownership e modos restritos, units/drop-in
e envs idênticos aos esperados, inclusive chave pública atual do hub.
Não recria contas, não sobrescreve runtime e não repete migrations.
Se houver divergência, recusa retomada; não limpar manualmente
nem enfraquecer permissões. Mantém rollback em falha.

Retomada específica desta execução:

```bash
bash deploy/gateway/physical-lab-transport.sh LAB-FINAL-3-4 \
  --resume /root/mkm-gateway-transport-backup.4yENaN
```

Esperados GATEWAY_LAB_RESUME_ARTIFACTS_OK e os quatro marcadores
da fase 2. Ainda não homologado na VPS. API e RouterOS inalterados;
nenhum operador autorizado.

### Fase 2 — runtime independente da árvore de produção

Retomada no commit 74232fa: GATEWAY_LAB_RESUME_ARTIFACTS_OK,
backup original confirmado, mas GATEWAY_RUNTIME_NOT_READABLE
para mkm_gateway_transport. A falha ocorreu antes de alteração
do HBA/LOGIN. O runtime sob /opt/mikrotik-manager/gateway-runtime
herda a restrição de travessia do diretório privado da API principal
(causa provável; não foi necessário afrouxar esse diretório).

As duas units passam a usar /opt/mkm-gateway-runtime, independente
da árvore da API. O instalador em modo resume aceita exclusivamente
a árvore antiga OU a nova, verifica conteúdo/ownership/modos e
aceita apenas units exatamente iguais à versão revisada anterior
ou nova (diferença do caminho). Com serviços parados, role NOLOGIN,
HBA original e zero sessões/operadores, move a árvore validada para
o novo caminho e atualiza somente as units que precisam do caminho
novo. Uma retomada após realocação verifica a árvore nova. Não
altera modos/ACLs da API principal, não recria contas, não copia
segredos, não aplica migrations. Se ambos os caminhos existirem ou
algum arquivo divergir, interrompe. Mantém backup original e
rollback de HBA/role/sockets; a realocação não é revertida.
Confirma leitura por ambas as contas antes de modificar HBA;
namei -l do package.json apenas em caso de nova falha.
Esperados GATEWAY_LAB_RESUME_ARTIFACTS_OK,
GATEWAY_LAB_RUNTIME_RELOCATED, GATEWAY_LAB_RUNTIME_ACCESS_OK,
e os marcadores de peer auth, guard, broker e conclusão.
Ainda não executado na VPS. A API lab permanece inalterada.

### Fase 2 homologada na VPS e fase 3 (API)

Commit 251371d: os sete marcadores de retomada, realocação, acesso
ao runtime, peer auth, guard systemd, broker systemd e conclusão
passaram. Runtime definitivo desta instalação /opt/mkm-gateway-runtime.
Broker real ativo, namespace/capabilities conferidos, guardião
real respondeu ao peer correto e negou chave do hub. Backup HBA
original /root/mkm-gateway-transport-backup.4yENaN. Ainda zero
operadores e sessões; não houve login WinBox.

deploy/gateway/physical-lab-api.sh LAB-FINAL-3-4 OPERATOR-1:
fase 3, somente por root no worktree sem .env. Confirma DB
mkm_routeros_lab:55432, migrations 32, CHECK de escopo físico,
serviços ativos, socket root:mkm_gateway_frontend:660, usuário
ativo único ID 1 e zero sessões/operadores. Verifica processo da
API lab (UID/grupo, cwd, entrypoint e valores não secretos do
ambiente), saúde inicial e PID produção. Não exibe .env, JWT,
senhas ou conteúdo de /proc/environ.

Copia código e dependências do worktree para release separado
/opt/mkm-gateway-lab-api, root-owned, sem copiar .env. Testa carga
de módulos Node sob mkm_lab_api. Mantém cwd /opt/mkm-routeros-lab
e configuração original da API, inclusive arquivo de ambiente,
sem modificar runtime compartilhado por monitor/worker. Cria
drop-in exclusivo de mkm-lab-api.service substituindo somente
ExecStart, acrescentando EnvironmentFile de flags do gateway e
grupo suplementar frontend. Flags de tickets/stream=1, flag de
provisionamento automático WinBox=0. Reinicia somente serviço
mkm-lab-api, confere saúde, PID/entrypoint/env, grupo suplementar
e visibilidade do socket dentro do namespace de montagem do
processo. Verifica 401 para emissão sem sessão e upgrade com
JWT inválido; sem emitir JWT, ticket válido ou enviar comandos
ao roteador. Verifica PID da produção inalterado. Não altera
Nginx ou abre porta pública; laboratório segue loopback 3001.

Por último, confirmação explícita OPERATOR-1 na CLI autoriza
usuário ativo ID 1, em transação com recibo audit_logs. CHECK
do banco continua restringindo equipamento 3, reserva 4, WinBox.
Não cria conta RouterOS, não autoriza outros usuários, não
concede acesso administrativo automático fora do laboratório.
Falha anterior à autorização tenta remover apenas drop-in/flags
novos e restaurar API lab anterior; release isolado pode ficar
para inspeção, não repetir cegamente. Backup da unit original
root-only. Não reverte migrations ou transporte. A execução
ainda não foi homologada na VPS. O login nativo, credenciais
humanas, revogação física e integração Electron real serão
verificados separadamente. Sem mudança em produção.

### Fase 3 homologada na VPS

Commit 149c6bc: os seis marcadores da fase de API passaram.
Backup da unit em /root/mkm-gateway-lab-api-backup.GV1Yx1.
Release /opt/mkm-gateway-lab-api, serviço mkm-lab-api.service,
loopback 3001, grupo frontend e endpoints confirmados. Produção
manteve o PID. Operador 1 habilitado explicitamente e escopo
do banco permanece equipamento 3/reserva 4/WinBox. Ainda não
há evidência de emissão/claim/encerramento reais desta instalação.
Não repetir instalador, não promover produção.

### Primeira prova Electron/WinBox real

Usar somente ambiente lab pelo túnel SSH local 127.0.0.1:13001
para loopback 3001 na VPS. Nenhuma publicação no Nginx.
Conta humana descartável no RouterOS, nome mkm-winbox-lab,
grupo dedicado mkm-winbox-lab policy=read,winbox, address
10.10.0.1/32, senha forte individual definida pela UI local,
sem compartilhamento/argv/cache intencional. Não reutilizar
mkm-maintenance nem alterar admin existente. Não usar grupo full
para a primeira prova; read permite observar estado/configuração,
não é garantia de ocultação de todos os dados. Não fazer mudanças
na sessão de teste. Confirmar /user active com nome, via winbox
e origem do hub durante a sessão, fechar WinBox e conferir
gateway_sessions sem hash, ticket ou segredos. Se conexão não
funcionar, não tentar endereço direto nem credenciais legadas.
Ao terminar, remover conta de teste e grupo dedicado se vazio.
Pendentes autenticação humana automatizada, isolamento de
cliente local, UX definitiva e homologação do logout/revogação.

### Primeira autenticação WinBox física

10/12/2026: operador relatou abertura e login manual no WinBox
nativo pelo gateway. Evidência RouterOS /user active: conta de
teste mkm-winbox-lab, via=winbox, address=10.10.0.1, grupo dedicado,
RouterOS 7.22.2. Desktop mostra endereço loopback temporário
127.0.0.1:42075 e retornos IPC success. Transporte e autenticação
humana manual comprovados; recibos de claim/encerramento no
PostgreSQL e revogação ativa ainda precisam de confirmação.
A captura mostra remember password marcado: tratar credencial
de teste como potencialmente persistida, desmarcar, remover
eventual entrada salva e revogar/remover a conta após o teste.
Não reutilizar a senha. Credenciais de produto ainda não definidas.
Gateway transporta bytes; ticket autoriza túnel, não autentica
o usuário no RouterOS. Não conceder policy ao mkm-maintenance
automaticamente. Avaliar credenciais individuais temporárias,
worker separado, limpeza durável e modo nativo sem senha em argv.

### Decisão definitiva: gateway de transporte, não cofre de credenciais humanas

Aprovado pelo responsável do projeto após prova física: para equipamentos
gerenciados, MKM apenas autoriza, estabelece, mantém e encerra o transporte
administrativo. O técnico autentica diretamente no WinBox/RouterOS com sua
própria identidade. Não criar usuário administrativo no provisionamento,
não gerar, receber, armazenar, recuperar ou injetar senha humana; não
ampliar permissões de mkm-maintenance. As propostas anteriores de
credenciais humanas temporárias e login automático ficam superadas.
mkm-monitor continua REST de leitura, mkm-maintenance continua identidade
técnica separada de manutenção com escrita/FTP já previstas. A exceção
WinBox no firewall segue automatizada sob a flag existente, ainda sujeita
à homologação do novo .rsc. Não confundir ticket do túnel com autenticação
RouterOS. Auditoria registra metadados da sessão de transporte, não senha,
login RouterOS, conteúdo ou comandos. WinBox pode persistir credenciais
por decisão do usuário fora do MKM. Conta temporária mkm-winbox-lab deve
ser retirada ao encerrar a prova. Fluxo legado ainda contém credenciais:
revisão/migração e eliminação controlada do armazenamento humano legado
são pendências antes de afirmar que todo o produto atende esta decisão.

Próximo: conferir recibos reais de emissão/claim/encerramento, sem
selecionar ticket_hash ou segredos. Depois, prova de revogação ativa
e Etapa 10.4 SSH com identidade humana independente. O SSH atual foi
configurado password-authentication=no para a manutenção; não mudar
essa política silenciosamente, reutilizar chave oficial de manutenção
ou elevar permissões. Preferir chaves humanas já autorizadas e pin de
host verificado; definir compatibilidade com login por senha separadamente.
A restrição física do banco permanece WinBox até decisão explícita
de expansão do laboratório. Nenhuma mudança de runtime nesta rodada.

### Encerramento WinBox físico e início da etapa 10.4

Consulta read-only do PostgreSQL mkm_routeros_lab: sessões 1, 2 e 3,
operador 1, equipamento 3, protocolo winbox, com issued_at, claimed_at,
ended_at e end_reason=closed. Duração aproximada após claim: 48 s,
72 s e 219 s. Zero claims pendentes de encerramento. Operador informou
remoção da conta temporária. Fluxo principal WinBox comprovado, inclusive
recibo de encerramento; revogação ativa física, corrida de porta local,
integração UI e migração de credenciais legadas continuam pendentes.

Etapa 10.4A: migration 033_gateway_ssh_host_pin.sql substitui somente
mkm_gateway_issue, preservando locks, autorização, prazo, auditoria
e grants existentes. Para protocolo SSH, inclui exclusivamente
sshFingerprint público já registrado pela matrícula verificada;
recusa pin ausente ou não canônico. WinBox mantém recibo anterior.
gatewayService projeta somente id, ticket, expiresAt e, para SSH,
sshFingerprint validado. Não entrega host arbitrário, credencial
humana, chave privada de manutenção ou nome de usuário. O fingerprint
não é autenticação por si só: futuro cliente SSH deverá verificar
criptograficamente a chave apresentada pelo servidor contra esse pin
antes de autenticar, rejeitando divergência inclusive após rotação.
Não há novo campo no banco nem alteração da política RouterOS.
O cliente SSH ainda não foi implementado; manter flag/escopo físico
WinBox e não aplicar 033 no lab ativo nesta rodada.

Dois novos testes de rota, fixture PostgreSQL verifica pin de SSH
e ausência de pin no WinBox. Runners descartáveis avançam para 033;
instaladores históricos de fase física continuam 030–032 e não
devem ser repetidos. Rodar node --test tests/gateway/gatewayRoutes.test.js
e bash tests/gateway/run-postgres.sh no worktree sem .env.
Sem nova dependência ou alteração em produção.

### Homologação 10.4A — contrato SSH

VPS, commit 666b0c3: sete testes Node aprovados, zero falhas/ignorados;
MIGRATIONS_001_033_OK, GATEWAY_AUTHORIZATION_POSTGRES_OK,
GATEWAY_LIFECYCLE_FENCE_OK, GATEWAY_REVOCATION_RECOVERY_OK.
git diff --check sem saída. PostgreSQL descartável apenas; migration
033 ainda não aplicada ao lab físico. Escopo do lab permanece WinBox.
Próxima entrega: preparador OpenSSH no desktop com pin RSA estrito,
autenticação humana por chave local/agent e nenhum segredo em argv.

### Etapa 10.4D — atualização física restrita ao SSH

Mint, commit 158c311: 59 testes (26 gateway e 33 terminal), todos
aprovados, zero falhas/ignorados. Warning MODULE_TYPELESS_PACKAGE_JSON
não impeditivo; não alterar package.json global por esse motivo.
deploy/gateway/physical-lab-ssh.sh LAB-FINAL-3-4-SSH confirma
cluster lab 55432, migration 032, operador 1, ausência de claims ou
tickets válidos pendentes, serviço/flags/drop-in esperados. Obtém
a chave RSA pública apresentada pelo roteador via ssh-keyscan no
namespace e compara com o pin previamente matriculado (não TOFU,
não autentica usuário, não regenera chave). Em divergência recusa
antes de alterar o ambiente. Backup custom root-only e drop-in.
Release root-owned separado /opt/mkm-gateway-lab-api-033,
sem .env ou segredos copiados. Para só API lab, aplica migration
033, inicia novo release com configuração anterior e verifica
saúde, grupo, socket, HTTP 401 e PID produção/broker inalterados.
Última transação amplia CHECK local para WinBox e SSH exclusivamente
equipamento 3/reserva 4, preservando autorização operador 1.
Sem restart do broker, alterações de HBA/Nginx ou RouterOS.
Falha após início da alteração tenta restaurar drop-in/API anterior;
033 é retrocompatível e pode permanecer aplicada; não restaurar
dump automaticamente nem repetir instalador cegamente. A nova
restrição só é aplicada no commit final. Instalador ainda não
executado na VPS; backup/listagem não substitui prova de restore.

Prova física: identidade humana temporária criada manualmente
pelo operador no roteador, grupo read,ssh, address 10.10.0.1/32,
chave pública Ed25519 pessoal importada manualmente e privada
mantida no Mint protegida por passphrase e ssh-agent. Não criar
conta administrativa no provisionamento, não utilizar mkm-maintenance,
não alterar password-authentication=no. Teste via terminal integrado
com /system identity print, depois fechar e verificar recibos.
Remover chave/conta/grupo temporários ao final. Handshake real e
revogação ativa ainda pendentes; política do cliente rejeita pin
divergente, prova negativa de handshake ainda não executada.

### Etapa 10.4E — autenticação humana por senha ou chave pessoal

Prova física 10/12/2026: captura do terminal integrado com prompt
[mkm-ssh-lab@LAB-MIKROTIK], RouterOS 7.22.2, confirma handshake e
autenticação SSH por chave humana no gateway. Os marcadores da
implantação 033 e recibos SSH ainda não foram enviados; não presumir
homologação de todos os passos ou do encerramento.

Decisão do responsável: mesma identidade humana do WinBox quando
ela possuir policy ssh; senha digitada no prompt nativo OpenSSH,
sem cadastro, geração ou armazenamento de credencial humana pelo SaaS.
Chaves pessoais são opcionais e continuam sob gestão do técnico.
mkm-monitor e mkm-maintenance permanecem identidades técnicas distintas.
Provisionamento completo com matrícula SSH passa a aceitar política
yes-if-no-key exclusivamente se PROVISIONING_ENABLED,
MKM_ADMIN_GATEWAY_ENABLED, MKM_GATEWAY_STREAM_ENABLED,
MKM_BOOTSTRAP_DELIVERY_ENABLED, MKM_ENROLLMENT_ENABLED e
MKM_GATEWAY_SSH_PASSWORD_PROVISIONING_ENABLED forem 1.
Sem a última flag (nova, desligada por padrão), permanece no.
Não usar password-authentication=yes. Não criar usuário/grupo humano.
A instalação verifica exatamente uma chave SSH de manutenção após
importação e antes de configurar política/habilitar o serviço.
Mantém senha aleatória técnica já existente, firewall restrito
hub /32, strong-crypto=yes, forwarding-enabled=no, porta 22,
serviço restrito ao hub. A política é global no RouterOS:
usuários elegíveis sem chave passam a poder autenticar por senha,
incluindo mkm-maintenance caso sua chave seja removida futuramente.
Por isso preservar a chave técnica, senha aleatória não divulgada
e revisar senhas fortes/permissões de todas as contas SSH antes de
habilitar; não prometer key-only independente da presença da chave.
Não modifica equipamentos já provisionados automaticamente.
Para LAB-FINAL, alteração local assistida após backup, validação
da tag da reserva, chave técnica, serviço restrito, strong crypto
e forwarding desabilitado; testar com conta humana sem chave e
senha forte. Rollback local password-authentication=no.
Não utilizar admin/admin. Confirmar que manutenção continua operando.
A flag automática ainda não deve ser habilitada antes de prova
física do novo script; nenhuma alteração de runtime ou produção
nesta rodada. Três novos testes de geração; não executam RouterOS.
Cleanup continua desabilitando SSH gerenciado, sem restaurar
configurações globais antigas. Sem migrations ou dependências novas.

### Homologação 10.4E — SSH humano por senha

10/12/2026: VPS commit e9ff2d4, 30 testes bootstrap e política
SSH aprovados, zero falhas/ignorados, git diff --check sem saída.
Operador confirmou login SSH por senha no terminal integrado do
Electron, com prompt admin@LAB-MIKROTIK (RouterOS 7.22.2).
Fluxos principais WinBox e SSH (chave pessoal e senha humana)
comprovados em hardware. Alteração local assistida da política
SSH homologada pelo login relatado; novo script automático ainda
não importado em reserva nova. Flag de provisionamento permanece
desligada até homologação dessa importação. Não inferir que todos
os usuários podem usar senha: policy ssh e ausência de chave são
necessárias com yes-if-no-key. Ainda pendentes recibos SSH de
encerramento, verificação pós-alteração da manutenção, revogação
ativa física e teste negativo de pin em handshake completo.
Próxima etapa 10.5: integração definitiva da interface sem
credenciais humanas no fluxo gerenciado. Revisar caminho legado
e disponibilidade por equipamento/protocolo, sem ampliar escopo
do laboratório nem promover produção automaticamente.

### Etapa 10.5B — aposentadoria das senhas administrativas do inventário

A integração visual 10.5A foi confirmada pelo operador após correção
do JSX e do teste isolado de sintaxe. WinBox e SSH abriram pela página
Conexões. Durante a prova, LAB-FINAL apresentou certificado revogado;
monitoramento recusou, incidente abriu e encerrou após seleção do
certificado autorizado. Procedimento separado em
[manual de suporte TLS](suporte-incidente-tls-certificado-revogado.md).
Causa da regressão TLS permanece não identificada.

Revisão das fontes: equipmentService recuperava/decriptava senha
administrativa de equipments, e create/update escreviam os três
campos de cifra. O Electron já havia deixado de usar esse endpoint
na 10.5A; seu cadastro atual só edita metadados. O coletor REST
getMonitoringCredentials lê exclusivamente monitoring_settings
(join equipments apenas para host/reserva), e a adoção controlada
usa provisioning_bootstrap_credentials e grava monitoring_settings.
Não confundir os dois conjuntos de credenciais.

Nesta entrega equipmentService não importa serviço de cifra e
não lê/escreve password_ciphertext, password_nonce ou
password_auth_tag. Campo password removido do contrato POST/PUT,
rejeitado explicitamente (inclusive null/vazio) antes de AJV
descartar propriedades adicionais. Endpoint autenticado antigo
GET /equipments/:id/credentials retorna 410/no-store sem consultar
equipamento, sem descriptografar e sem retornar segredos. Clientes
antigos que ainda dependam dele terão de ser atualizados.
Nome de usuário cadastral permanece como metadado compatível com
SSH legado, adoção e schema; não é usado no gateway humano.

034_retire_equipment_credentials.sql, transação com limites de
lock/statement, bloqueia escrita concorrente no inventário, recusa
adoção pendente em linha que seria alterada (updated_at participa
do snapshot), limpa somente os três campos administrativos não
nulos e registra contagem de linhas/database_actor na auditoria.
CHECK impede novos valores inclusive por cliente antigo. Colunas
vazias mantidas por compatibilidade com finalização de ciclo de vida,
que explicitamente as seta NULL. Não alterar monitoring_settings,
bootstrap credentials, chaves de manutenção, CA, sessões, métricas
ou certificados. Não desabilitar criptografia da credencial técnica.
O expurgo lógico não remove bytes históricos de WAL, páginas antigas,
backups, réplicas ou caches do cliente. Antes da promoção, planejar
retenção segura desses artefatos e rotação de credenciais humanas
anteriormente armazenadas. Credenciais de monitoramento legado podem
ter sido configuradas com usuário humano pelo operador; ainda precisam
de revisão assistida e, se necessário, substituição por conta técnica
dedicada. Não inferir privilégio apenas pelo nome da conta nem apagar
credencial REST ativa automaticamente.

Dois testes Node do contrato HTTP/serviço, mocks sem conexão ao banco.
Runner PostgreSQL descartável agora executa 001–034, insere antes da
034 fixture com senha administrativa e credencial REST distintas,
confere nulidade administrativa, preservação exata da REST e recibo,
recusa INSERT/UPDATE com senha e remove fixture antes dos testes
de autorização/revogação. Runner de transporte também passa a 034
e corrige contagem anterior divergente. Testes ainda não executados
na VPS. Nenhuma migration aplicada ao banco ativo, nenhuma unit
reiniciada, nenhuma alteração do RouterOS ou Electron nesta entrega.
Próximo: após testes, preflight de contagens sem segredos, confirmar
ausência de adoções pendentes, backup e implantação restrita ao lab
com verificação da coleta e HTTP 410. Produção permanece intacta.

### Homologação descartável 10.5B e instalação física 034

VPS, commit b4ef6d5: 12/12 testes Node (dois inventário,
dez configuração de monitoramento), zero falhas/ignorados.
MIGRATIONS_001_034_OK, GATEWAY_LEGACY_CREDENTIALS_RETIRED_OK,
GATEWAY_AUTHORIZATION_POSTGRES_OK, GATEWAY_LIFECYCLE_FENCE_OK e
GATEWAY_REVOCATION_RECOVERY_OK. git diff --check sem saída.
Expurgo seletivo e preservação exata da credencial REST comprovados
em PostgreSQL descartável, não no banco ativo.

Novo deploy/gateway/physical-lab-credentials.sh exige argumento
LAB-FINAL-3-4-RETIRE-CREDENTIALS e worktree sem .env.
Confirma PostgreSQL lab 55432/033, escopo existente, operador 1,
zero claims/tickets válidos pendentes, zero adoções pendentes,
coleta LAB-FINAL online recente, usuário mkm-monitor e
serviços/processos/drop-in/flags esperados. Mostra somente contagens
de linhas antigas e credenciais de monitoramento legado para revisão.
Cria release root-owned /opt/mkm-gateway-lab-api-034 a partir
do release 033 realmente implantado, substituindo apenas
equipmentService.js e equipmentRoutes.js; não instala dependências,
não copia .env, não promove alterações de provisionamento.
Para apenas mkm-lab-api, revalida ausência de sessões e coleta,
faz pg_dump custom em diretório root-only, valida listagem e
checksum (não equivale a restauração testada). Com API parada,
prepara drop-in novo e aplica 034. Confere colunas vazias,
CHECK validado, recibo de auditoria e digest interno de todas
as credenciais/configurações REST idêntico ao anterior, sem
imprimir ou persistir o digest. Reinicia somente API lab,
confere health, identidade processo, grupo, socket e 401 sem
autenticação nas rotas antigas e gateway. HTTP 410 autenticado
já comprovado em teste Fastify; não gera JWT administrativo
artificial no servidor para testar a rota ativa. Aguarda nova
coleta online após a inicialização, confirma PIDs inalterados
do monitor lab, broker e API/monitor produção. Sem mudança de
HBA, Nginx, RouterOS, escopo ou flags de provisionamento.
Em falha antes de 034, tenta restaurar drop-in/release anterior.
Se 034 estiver aplicada ou estado incerto, não reativa endpoint
antigo nem restaura dump automaticamente; API lab pode ficar
parada para diagnóstico. Não repetir instalador cegamente.
Backup contém credenciais históricas e segue sujeito à política
de retenção/rotação, não é expurgo físico de WAL/backups.
Instalador ainda não executado. Próximo: fechar sessões WinBox/SSH,
executar uma vez, confirmar marcadores e então validar abertura
pela interface/recibos/revogação na 10.6. Nenhuma alteração
realizada no ambiente ativo nesta rodada.

### Homologação física 10.5B e prova de revogação 10.6A

VPS, commit 80e30d6: os oito marcadores da implantação 034
foram emitidos. LEGACY_ROWS_BEFORE=0 e
LEGACY_MONITOR_ROWS_REQUIRING_REVIEW=0. Backup root-only
/root/mkm-gateway-lab-credentials-backup.MgZVSu com checksum
confirmado. Release 034 ativo, CHECK validado, credenciais REST
inalteradas, nova coleta online e PIDs de monitor/broker/produção
preservados. Não houve remoção de senha histórica nessa instância
porque não havia valores. Produção e backups anteriores ainda
precisam de revisão independente antes de promoção.

10.6A: deploy/gateway/physical-lab-revocation.sh
LAB-FINAL-3-4-REVOKE-OPERATOR-1, execução interativa na VPS,
exclusivamente banco lab 55432/034, operador 1, equipamento 3,
reserva 4. Antes, abrir exatamente uma sessão WinBox e uma SSH
pela interface, autenticar no RouterOS e manter ambas abertas.
Não executar comandos de alteração no roteador durante a prova.
Confirma dois sockets TCP ESTAB do PID do broker em mkm-vpn,
monitor online recente e serviços esperados. Em transação,
bloqueia a linha do operador, exige exatamente os dois claims
vivos e ausência de tickets ainda válidos não reclamados,
desabilita apenas gateway_operators.enabled e registra auditoria.
Aguarda até 20 verificações de recibos, exige revoked_at, ended_at,
reason=revoked, ausência de hash e recibos de revogação e
encerramento das duas sessões. Confere ausência de sockets TCP
do broker para o roteador, mostra duração revogação->recibo.
Operador confirma no Mint fechamento do WinBox, fim do SSH e
recusa de nova abertura enquanto autorização desabilitada.
Não fazer logout do SaaS nesse teste. Mediante entrada explícita
RESTAURAR, revalida PIDs, sockets, monitoramento e ausência de
claims/tickets válidos antes de reabilitar o operador e auditar.
Sessões anteriores permanecem revogadas; nova abertura exige
novo ticket. Em falha/interrupção após desabilitação, não restaura
automaticamente; manter negado até verificar recibos/sockets e
estado do operador, sem editar ended_at manualmente. Nenhuma
mudança na conta humana RouterOS, credencial técnica, firewall,
serviço ou produção. Teste ainda não executado na VPS. A prova
cobre revogação central por operador, não todos os gatilhos nem
a proteção contra disputa local de porta; logout, teste negativo
do host SSH e demais cenários permanecem no plano 10.6.

### Homologação física 10.6A — revogação central

10/12/2026, VPS commit 2e829cf. Todos os sete marcadores
do procedimento físico passaram. Sessões 11 (WinBox) e 12 (SSH),
operador 1, equipamento 3/reserva 4: revogadas às 19:07:00 UTC,
recibos de encerramento com reason=revoked após 1,059 s e
1,377 s respectivamente (média 1,218 s). Auditoria e ausência
dos sockets do broker confirmadas pelo script. Operador confirmou
fechamento das conexões e recusa de novas aberturas enquanto
desabilitado; novas sessões possíveis após RESTAURAR.
Autorização restaurada, monitoramento online e PIDs preservados.
Tempos medem revogação persistida até recibo de fechamento,
não SLA nem latência máxima garantida. Sem alteração RouterOS.
A prova cobre revogação por desabilitação do operador no banco;
logout, troca de identidade autenticada no desktop e prova
negativa de handshake SSH com pin divergente ainda requerem revisão.

### Etapa 10.6B — encerramento do desktop e pin SSH negativo

deploy/gateway/physical-lab-desktop-closure.sh
LAB-FINAL-3-4-DESKTOP-CLOSURE é diagnóstico interativo somente leitura:
requer banco lab 034, operador 1 habilitado, dois sockets ESTAB
do PID do broker na namespace e dois claims vivos dos protocolos
WinBox/SSH com mesma sessão SaaS, equipamento 3/reserva 4.
Captura IDs, operador faz logout pelo Electron com conexões abertas.
Confere recibos (closed/revoked, dependendo da corrida entre fechamento
local e revogação central), auditoria, ausência dos sockets/claims
e revogação da sessão SaaS. Depois operador reloga, abre ambos e
fecha a janela principal sem logout. Confere novos IDs/sessão,
recibos e sockets encerrados, monitoramento online e PIDs inalterados.
Não espera revogação da sessão SaaS ao fechar aplicativo; persistência
para restauração é intencional. Nenhuma escrita SQL, nenhum restart.

Electron recebe correções de concorrência de identidade e
cancelamento. Teste negativo físico separado no Mint usa sessão
SaaS própria e ticket real, substitui pin exclusivamente na memória
do teste, não no banco nem no app. Recusa do OpenSSH antes de
autenticação, encerramento do túnel e logout da sessão de teste.
Não mudar pin matriculado, credencial RouterOS ou WireGuard.
Para conferir recibo adicional, consultar por ID retornado:
SELECT id,protocol,claimed_at,ended_at,end_reason FROM
public.gateway_sessions WHERE id=<id validado>;
nunca selecionar ticket_hash. Prova ainda não executada.
A etapa não inclui mudança no backend ativo ou migrations.
Regressão integral runtime 034, provisionamento automático em
novo equipamento, revisão da fronteira de segurança local e
promoção para produção continuam separados.

### Recibo físico 10.6B — 10/12/2026

VPS commit 468df1d: LOGOUT_SESSION_IDS=15,16 (auth_session_id=3),
QUIT_SESSION_IDS=17,18 (auth_session_id=4). Todos os quatro
recibos end_reason=closed, coerentes com fechamento local antes
de revogação central; não confundir revoked_at da sessão gateway
com revoked_at de user_sessions. Script comprovou auditoria,
ausência de sockets/claims, sessão SaaS 3 revogada, monitoramento
online e PIDs preservados. Marcadores DESKTOP_LOGOUT_OK,
DESKTOP_QUIT_OK e DESKTOP_CLOSURE_STAGE_OK emitidos com prefixo
GATEWAY_LAB_. Mint 71/71 testes, prova negativa SSH sessão 19
rejeitou o pin antes da autenticação e revogou sessão SaaS de
teste. Recibo SQL específico 19 ainda pendente de conferência
na regressão final. Pequeno log de close tardio após logout
corrigido no desktop, sem alteração da API ativa.
10.6B: cenários físicos previstos aprovados; resta regressão
final, incluindo conferência de recibos, correção desktop e
runtime descartável 034. Não promover produção.
