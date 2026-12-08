# Provisionamento — etapa 3: supervisão e isolamento

Base: f8f1be6, núcleo WireGuard Agent homologado. Templates e
laboratório experimental, **não instalar no servidor operacional ainda**.

## Topologia

O novo hub mkm-hub vive no namespace de rede mkm-vpn. A interface
nasce no namespace que possui a conectividade UDP e é movida para
mkm-vpn. O socket de transporte WireGuard permanece no namespace
de origem. Proposta de porta UDP 51821, diferente da VPN legada
51820; confirmar disponibilidade e firewall externo antes de deploy.
Não abrir porta nem modificar rotas/firewall do host nesta etapa.

Dentro do namespace: 10.10.0.1/24, somente lo e mkm-hub, sem veth,
sem default route, sem encaminhamento IPv4/IPv6. O prefixo coincide
intencionalmente com as reservas atuais, mas fica isolado da VPN
legada. Não há migração do LAB existente nem acesso à LAN dos clientes.
Atribuição de peers segue /32. Para clientes RouterOS, ainda serão
necessários endereço/rota para o hub, firewall próprio e bootstrap.
O Linux host/API/Monitoring Engine ainda não alcançam a nova rede:
a próxima integração deve escolher um transporte interno autenticado
para operações REST/SSH/WinBox no namespace (sem simplesmente abrir
roteamento geral ou reutilizar o prefixo no host). Não alegar
monitoramento operacional antes dessa integração.

isolation.nft (aplicado exclusivamente no namespace dedicado):
- input default drop; loopback e respostas IPv4 established/related
  provenientes de mkm-hub; contador/drop para tráfego novo de peers.
- forward default drop, contador/drop explícito; bloquear clientes
  entre si mesmo se forwarding for habilitado indevidamente.
- output default drop; loopback, ICMP echo-request e TCP 22/8291/8443
  destinados à rede de gerenciamento pela interface do hub.
- socket Unix do PostgreSQL não usa rede IP.
- Não protege contra administrador local ou agente comprometido
  com CAP_NET_ADMIN no próprio namespace. Esse privilégio pode ler
  a chave privada do hub via netlink e alterar regras/peers locais;
  o isolamento reduz o alcance, não constitui sandbox completo.
- Política não controla tráfego LAN/internet que clientes encaminham
  fora do túnel; não abrir serviços de gerenciamento publicamente.

## Preparação para systemd

deploy/wireguard/mikrotik-wireguard-hub.service: oneshot root,
RemainAfterExit, hub-up.sh e hub-down.sh. Chave persistente root:root
0600, em /etc/mikrotik-manager/wireguard/hub.key, não versionada.
Recusa namespace/interface preexistentes, prepara nft antes de
subir interface, limpa recursos próprios se inicialização falhar.
Não importa a configuração da VPN legada; não usa wg-quick save.
Os arquivos e diretórios de scripts/config devem ser root-owned e
não graváveis por conta da API nem do agente. O operador deve
verificar a porta, namespace, dependências e arquivos antes de deploy.
Não substituir namespace manualmente enquanto serviço ativo.

mikrotik-wireguard-agent.service: oneshot separado, conta Linux
mkm_wireguard_agent, NetworkNamespacePath=/run/netns/mkm-vpn,
CAP_NET_ADMIN única capability, NoNewPrivileges, ProtectSystem=strict,
ProtectHome, PrivateTmp, PrivateDevices, RestrictNamespaces, limites
128 MiB, 50% CPU e 32 tasks (proposta inicial, não benchmark).
Lock flock local persistente entre ciclos + advisory lock DB 704007.
Timeout de ciclo 300s; conflitos, bloqueios ou erros fazem runner
sair com status não zero (registros sanitizados no PostgreSQL).
Timer: OnBootSec=15s, OnUnitInactiveSec=10s, AccuracySec=1s.
Não instalar, iniciar nem habilitar os units nesta etapa.
Para parar futuramente: parar/desabilitar timer antes do hub.
Reconciliação não restaura chaves/namespace se chave persistente
for perdida; backup seguro da chave e teste de boot são pendentes.

## Acesso restrito ao banco

Runner deixa de carregar dotenv/API .env e usa pool próprio de
uma conexão, socket Unix absoluto, role fixa mkm_wireguard_agent,
statement_timeout 5s e search_path explícito pg_catalog,public.
deploy/wireguard/agent-role.sql é script DBA separado das migrations:
aplicar somente após migration 010, no banco correto, uma vez.
Cria role LOGIN sem superusuário/CREATEDB/CREATEROLE/replicação,
SELECT somente colunas de estado/endereço/chave pública e UPDATE
somente claim/estado observado/código/data. Não pode alterar estado
desejado, criar/apagar peers ou acessar senhas/tokens. Verifica
privilégios PUBLIC básicos; DBA deve revisar todos os grants,
memberships, default privileges e CONNECT a outros bancos.
Produção prevista: conta Linux homônima sem login, autenticação
PostgreSQL peer por socket (/run/postgresql); regra local específica
para banco/role antes de regras genéricas, negar acesso a outros
bancos para a role e não alterar autenticação da API. Se CONNECT
estiver revogado, DBA deve conceder apenas ao banco necessário.
Nenhuma senha de produção no agent.env; flag desabilitada no exemplo.

## Homologação

Novos testes: dois de configuração e um integrado opt-in.
O teste integrado usa PostgreSQL 16 descartável e socket bind-mounted
em /tmp/mkm-runtime.XXXXXX/socket, banco exclusivo mkm_agent_runtime_test,
schema public inicialmente vazio. Autenticação local trust apenas no
container descartável (não comprova peer auth da conta OS). Aplica
001–010 e script de role, verifica operações proibidas, cria reservas
e peers, executa runner verdadeiro com flock e SQL real, valida
estado observado e dois clientes WireGuard reais. Usa chave de hub
temporária 0600 e nomes isolados. Checa handshakes, ping hub->cliente,
bloqueio de ping cliente->hub com contador nft, bloqueio entre
clientes inclusive com forwarding temporariamente ativo, TCP 8443
permitido e TCP 8080 negado com serviço de teste realmente ouvindo,
recriação do hub com mesma chave, recuperação e revogação de um peer.
Não testa RouterOS, TLS, serviço systemd real, autenticação peer,
reinício completo da VPS ou desempenho sob carga.

Pré-requisitos: root na VPS para unshare, iproute2, wireguard-tools,
nftables, util-linux (unshare/flock), ping, Docker, Node/npm. Usar
worktree descartável. Para integração, montar socket do PostgreSQL
Docker em diretório único /tmp/mkm-runtime.XXXXXX/socket; usar
POSTGRES_DB=mkm_agent_runtime_test e autenticação local trust
explicitamente apenas no container de teste. Rodar
scripts/test-wireguard-runtime.sh <socket> via bash. O wrapper cria
mount/net namespace descartável, mascara /run com tmpfs privado e
não toca os namespaces do host; o teste recusa namespace não isolado,
interfaces além de lo e banco previamente migrado. Não rodar com
flags de integração no host. Não usar URL ou banco de produção.
Nenhum novo pacote NPM. Suíte completa esperada: 321 testes, 318
aprovados e 3 skips com URL da etapa anterior; kernel e runtime
executados isoladamente, 320 distintos se ambos passarem.
O assistente não executou esta revisão na VPS nem obteve acesso
direto ao ambiente de execução. Homologação pendente.

## Pendências antes de implantação

Revisão real de systemd/role/peer auth, unidade supervisionada em
ambiente controlado e boot completo, política de gestão dos namespaces
e rota do monitor/gateway, porta UDP pública dedicada e firewall host,
isolamento e segurança no RouterOS, reserva/revogação ponta a ponta,
emissão/renovação TLS e bootstrap. Não aplicar migrations 009/010
nem instalar/ativar serviço no ambiente operacional nesta rodada.
