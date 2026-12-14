# MikroTik Manager API — arquitetura, operação e histórico

**Marco estável: 13/12/2026 — Etapa 11, ambiente principal homologado.**

> Este índice e as seções seguintes descrevem o estado atual. O histórico integral anterior foi mantido mais abaixo para rastreabilidade; comandos, flags, endereços e resultados históricos NÃO devem ser executados como procedimentos atuais. Os documentos específicos em docs/ continuam sendo referências de desenvolvimento, não instruções indiscriminadas de produção.

## Estado homologado

| Componente | Referência |
|---|---|
| API executada na VPS | `a9782b2a9181cf9859fd0d3ded021843d2b7c0dc` |
| Electron homologado | `6c86d52a6ef437e039339968dc867cfe8d93958a` |
| PostgreSQL principal | migrations 001–038 |
| Ambiente | Ubuntu 24.04, Node 26.13.1, npm 11.20.0 |
| Hardware | hEX lite, RouterOS 7.22.2; estação Linux Mint |
| Regressão API | 547 casos, 539 aprovados, 8 opt-in não executados, zero falhas |
| Regressão Electron | 100 aprovados, zero falhas |
| npm audit API | zero vulnerabilidades reportadas em 13/12/2026 |

A implantação interna foi homologada; não é certificação de segurança, SLA, produto multi-tenant ou lançamento comercial. O commit executável acima permanece a referência da release mesmo após commits exclusivamente documentais.

## Arquitetura atual

```mermaid
flowchart TD
 E[Electron Main / HTTPS JWT] --> N[Nginx]
 N --> A[Fastify / loopback]
 A --> D[(PostgreSQL)]
 M[Monitoring Engine] --> D
 R[Retention Engine] --> D
 A -->|socket Unix / ticket| G[Gateway broker + guard]
 M -->|socket Unix| T[Monitor transport]
 G -->|WireGuard / WinBox ou SSH| H[RouterOS]
 T -->|REST TLS / 8443| H
 W[WireGuard Agent] --> D
 C[Certificate Manager] --> D
 S[Maintenance SSH] --> H
 V[Renewal verifier] --> T
 V --> D
```

Desktop não acessa diretamente PostgreSQL. O Nginx termina TLS externo (Certbot/Let's Encrypt) e encaminha à API em 127.0.0.1:3000. O certificado REST interno do roteador é distinto do certificado público da API. A coleta central não depende do Electron aberto. Gateway administrativo usa tickets de uso único, broker isolado, guarda de kernel e autenticação humana nativa; a API não recebe a chave CA privada nem chaves privadas SSH de manutenção.

## Ambiente principal versus laboratório

| Item | Principal | Laboratório |
|---|---|---|
| Banco | mikrotik_manager / 5432 | mkm_routeros_lab / 55432 |
| Namespace | mkm-primary-vpn | mkm-vpn |
| Hub | mkm-primary | mkm-hub |
| Rede de gestão | 10.11.0.0/24 | 10.10.0.0/24 |
| Hub IP | 10.11.0.1 | 10.10.0.1 |
| UDP WireGuard | 51822 | 51821 |

Pool explícito de endereços .4–.254; não preencher automaticamente o pool nem reutilizar IP antes de confirmar isolamento. Não modificar o laboratório ou VPN corporativa para promover o principal.

## Implantação e serviços

Runtime versionado root-owned em /opt/mkm-primary-release-a9782b2a9181, acessado por /opt/mkm-primary-runtime (link). O checkout histórico /opt/mikrotik-manager/api mantém a configuração privada da API, não é o runtime ativo. Unidades principais: mikrotik-api.service, mikrotik-monitor.service, mikrotik-retention.timer, mkm-primary-runtime.target, mkm-primary-hub.service, transportes REST, bootstrap, renovação e sockets broker/guard. Workers e timers globais cuidam de peers, emissão, renovação, matrícula, manutenção e desprovisionamento. Target e dependências de boot foram configurados e validados após reboot na release anterior; a release atual foi promovida e validada sem novo reboot.

Nginx: claim de bootstrap deve encaminhar para API principal, POST restrito, limite de corpo e logs de acesso desabilitados nesse endpoint; /gateway/stream precisa de upgrade WebSocket, HTTP/1.1, sem buffering e sem access log. Não reusar configuração histórica que aponta claim para laboratório. UFW permite UDP 51822 além do HTTPS/ACME necessário. Não expor 3000, PostgreSQL ou SSH/WinBox dos roteadores na internet.

## Provisionamento e ciclo de vida

Reserva autorizada -> script RSC confidencial -> claim HTTPS de uso único -> chave WireGuard gerada no roteador -> prova de túnel -> CSR local -> assinatura CA -> REST restrito -> verificação TLS/REST independente -> ativação transacional com primeira coleta -> matrícula SSH de manutenção. Desprovisionamento é assíncrono e exige confirmação de isolamento; arquivamento conserva histórico, purga remove dados operacionais e permite reutilização apenas quando seguro. Recibos e tombstones permanecem. Limpeza RouterOS é opcional e não restaura toda a configuração; descartar scripts confidenciais após uso. Expurgo de arquivos não garante apagamento de backups.

Migrations 009–015 estabelecem reserva, agente, transporte, certificados, bootstrap e ativação; 016–024 cobrem renovação e manutenção; 025–029 ciclo de vida, adoção, desprovisionamento, matrícula e expurgo; 030–034 gateway, cercas, recuperação, pin SSH e aposentadoria de senhas humanas; 035–036 perfil principal; 037 autorização excepcional de renovação antecipada; 038 função de bloqueio restrita na ativação.

## Segurança e matriz de autoridade

| Identidade / componente | Responsabilidade |
|---|---|
| mkm_primary_owner (NOLOGIN) | propriedade do banco e objetos |
| mikrotik_manager | allowlist combinada API, monitor e retenção |
| mkm_primary_wg_agent | reconciliação de peers |
| mkm_primary_proof / mkm_primary_cert_renewal | listeners privados |
| mkm_primary_cert_manager | assinatura CA e planejamento |
| mkm_primary_monitor_transport | autorização/transporte REST |
| mkm_primary_maintenance | manutenção SSH |
| mkm_primary_enrollment | matrícula e expurgo |
| mkm_primary_renewal_verify -> mkm_primary_cert_verifier | confirmação independente via SET ROLE |
| mkm_primary_transport | gateway administrativo |
| mkm_primary_decommission | ciclo de vida |
| guard Linux separado | operações de kernel limitadas |

Autenticação peer local para contas técnicas, sem acesso TCP ou outros bancos; owner não autentica. ACLs em deploy/stable/ e migrations. Migration 038 elimina UPDATE(username) nas credenciais bootstrap e UPDATE(created_at) nas CSR e certificados, substituídos pela função SECURITY DEFINER mkm_activation_lock_candidate(bigint), sem retorno de segredos ou mutação. A API mantém os locks transacionais e revalida o candidato. O arquivo primary-api-grants.sql ainda representa a fase de compatibilidade anterior à 038; não reaplicá-lo isoladamente depois da 038. Não conceder GRANT ALL.

AES-256-GCM protege credenciais técnicas; JWT e sessões revogáveis protegem acesso. Não armazenar senhas humanas RouterOS no inventário. CA privada, chaves SSH e chave do hub têm acessos separados. O verificador necessita da chave AES atual; configure somente via utilitário root-only, sem compartilhar o .env completo:

```bash
node /opt/mkm-primary-runtime/deploy/stable/configure-primary-verifier.js CHECK
```

CONFIGURE é operação explícita para instalação ausente; valida divergências e permissões, não gira a chave. Arquivo de destino root:root 0600 em /etc/mikrotik-manager/primary/services/renewal-verifier.env. Nunca publicar segredos. A separação de chaves por finalidade e de logins API/monitor/retenção permanece pendente.

## Renovação TLS em ambiente principal — 13/12/2026

Certificados REST de 90 dias; planejamento normal quando restam até 30 dias. Migration 037 permite autorização excepcional por DBA para reserva e certificado específicos, auditada, sem alteração de relógios ou validade. Workers geram CSR no RouterOS, assinam, importam e selecionam novo certificado; verificador independente exige novo fingerprint e consultas autenticadas antes de revogar logicamente o anterior.

Reserva 1 / LAB-MIKROTIK: autorização 23:28:25 UTC, plano 23:30:43, CSR 23:30:53, emissão 23:31:14, confirmação 23:35:12. Certificado 1 revogado logicamente no banco, certificado 2 válido até 13/03/2027 23:31:14 UTC. OpenSSL confirmou CA, IP e fingerprint do novo certificado. A falha inicial do verificador foi corrigida fornecendo a chave AES; o job retomou sem recriar CSR nem revogar prematuramente. Cinco verificações Desktop pós-renovação aprovadas. Não equivale a ciclo no vencimento natural sem intervenção desde instalação inicial. Logs atuais filtram estados e diagnósticos fixos, nunca encaminham saída bruta dos filhos.

## Operação e atualização

Inspeção não destrutiva:

```bash
readlink -f /opt/mkm-primary-runtime
cat /opt/mkm-primary-runtime/REVISION
curl -fsS http://127.0.0.1:3000/health
systemctl status mikrotik-api.service mikrotik-monitor.service mkm-primary-runtime.target --no-pager
systemctl list-timers --all
journalctl -u mkm-primary-renewal-verify-batch.service -n 20 --no-pager
```

Para regressão, use checkout limpo e descartável sem .env, Node compatível e imagem postgres:16 confiável já disponível:

```bash
npm ci
npm test
npm audit
sudo bash deploy/stable/test-primary-database-security.sh
```

O script de segurança usa PostgreSQL descartável sem rede e aplica 037/038 após transferência de ownership. Não direcionar fixtures ao banco operacional. O gerador de units/env cria configurações desativadas; prepare-primary e promote-primary históricos não são instaladores universais da release 038. Não reaplicar migrations já registradas.

Atualização operacional: verificar SHA/testes; preparar release nova com git archive e npm ci --omit=dev, sem .env; validar sintaxe, dependências e configuração; criar pg_dump -Fc protegido, catálogo pg_restore -l e SHA256; parar API/monitor/retenção e workers afetados de forma coordenada, preservar hub; aplicar somente migration pendente como owner apropriado; trocar symlink, iniciar serviços e verificar saúde, privilégios, timers e Desktop. Não misturar código antigo com ACL nova. Rollback da 038 exige compatibilidade explícita dos três grants anteriores; isso não desfaz o registro da migration. Não restaurar dump sobre dados ativos automaticamente. Backup deve incluir configurações e material criptográfico protegido, com restauração testada separadamente. A promoção final verificou backup e catálogo, não uma restauração completa.

## Evidências finais e próximos passos

- 11/12: provisionamento real no perfil principal, monitoramento, WinBox e SSH; boot restaurou peer e serviços. 
- 13/12: renovação real, regressão SQL de autorização e isolamento, migration 038, configuração verificador e release a9782b2. Marcadores MKM_PRIMARY_ACTIVATION_LEAST_PRIVILEGE_OK, MKM_STAGE_11_FINAL_RELEASE_REGRESSION_OK e MKM_STAGE_11_FINAL_RELEASE_PROMOTED_OK.
- Homologação final Desktop 7/7: login, inventário, online, monitoramento, histórico, WinBox e SSH.
- Pendências: oito testes opt-in da suíte, carga em escala real, separação de logins/chaves, revisão de dependências (aviso argon2), isolamento WAN, auditoria de comandos SSH, segurança de estação/WinBox, empacotamento e multiplataforma. Reboot anterior mostrou falhas em postfix e systemd-sysctl não investigadas nesta etapa. Revogação lógica não é CRL global nem remoção física automática. Não prometer SLA ou segurança absoluta.

## Documentação técnica consolidada por referência

Os documentos abaixo preservam as evidências e decisões de cada incremento. As ressalvas históricas de implantação devem ser interpretadas à luz do marco atual acima.

- [database optimization](docs/database-optimization.md)
- [fechamento etapa 10](docs/fechamento-etapa-10.md)
- [gateway administrativo etapa 10](docs/gateway-administrativo-etapa-10.md)
- [monitoring lock reuse](docs/monitoring-lock-reuse.md)
- [monitoring throughput](docs/monitoring-throughput.md)
- [provisionamento etapa 1](docs/provisionamento-etapa-1.md)
- [provisionamento etapa 2 wireguard](docs/provisionamento-etapa-2-wireguard.md)
- [provisionamento etapa 3 runtime](docs/provisionamento-etapa-3-runtime.md)
- [provisionamento etapa 4 monitoramento](docs/provisionamento-etapa-4-monitoramento.md)
- [provisionamento etapa 5 certificados](docs/provisionamento-etapa-5-certificados.md)
- [provisionamento etapa 6a bootstrap](docs/provisionamento-etapa-6a-bootstrap.md)
- [provisionamento etapa 6b entrega tls](docs/provisionamento-etapa-6b-entrega-tls.md)
- [provisionamento etapa 7 ativacao](docs/provisionamento-etapa-7-ativacao.md)
- [provisionamento etapa 8 routeros real](docs/provisionamento-etapa-8-routeros-real.md)
- [provisionamento etapa 8b consolidacao](docs/provisionamento-etapa-8b-consolidacao.md)
- [provisionamento etapa 8b recuperacao](docs/provisionamento-etapa-8b-recuperacao.md)
- [provisionamento etapa 8c1 recuperacao](docs/provisionamento-etapa-8c1-recuperacao.md)
- [provisionamento etapa 8c1 renovacao](docs/provisionamento-etapa-8c1-renovacao.md)
- [provisionamento etapa 8c1b emissao](docs/provisionamento-etapa-8c1b-emissao.md)
- [provisionamento etapa 8c1b reintentos](docs/provisionamento-etapa-8c1b-reintentos.md)
- [provisionamento etapa 8c1b runtime](docs/provisionamento-etapa-8c1b-runtime.md)
- [provisionamento etapa 8c1b solicitacoes](docs/provisionamento-etapa-8c1b-solicitacoes.md)
- [provisionamento etapa 8c1c routeros](docs/provisionamento-etapa-8c1c-routeros.md)
- [provisionamento etapa 8c1d confirmacao](docs/provisionamento-etapa-8c1d-confirmacao.md)
- [provisionamento etapa 8c1d troca](docs/provisionamento-etapa-8c1d-troca.md)
- [provisionamento etapa 8c1e cert probe](docs/provisionamento-etapa-8c1e-cert-probe.md)
- [provisionamento etapa 8c1e maintenance](docs/provisionamento-etapa-8c1e-maintenance.md)
- [provisionamento etapa 8c1e orquestracao](docs/provisionamento-etapa-8c1e-orquestracao.md)
- [provisionamento etapa 8c1e4 integracao](docs/provisionamento-etapa-8c1e4-integracao.md)
- [provisionamento etapa 8c1f agendamento](docs/provisionamento-etapa-8c1f-agendamento.md)
- [provisionamento etapa 8c2 4 ciclo de vida](docs/provisionamento-etapa-8c2-4-ciclo-de-vida.md)
- [provisionamento etapa 8c5 adocao](docs/provisionamento-etapa-8c5-adocao.md)
- [provisionamento etapa 8d regressao](docs/provisionamento-etapa-8d-regressao.md)
- [provisionamento etapa 9 6 arquivamento](docs/provisionamento-etapa-9-6-arquivamento.md)
- [provisionamento etapa 9 6 desprovisionamento](docs/provisionamento-etapa-9-6-desprovisionamento.md)
- [provisionamento etapa 9 6 expurgo chaves](docs/provisionamento-etapa-9-6-expurgo-chaves.md)
- [provisionamento etapa 9 6 matricula ssh](docs/provisionamento-etapa-9-6-matricula-ssh.md)
- [provisionamento etapa 9 fechamento api](docs/provisionamento-etapa-9-fechamento-api.md)
- [suporte incidente tls certificado revogado](docs/suporte-incidente-tls-certificado-revogado.md)

Repositórios: [Desktop](https://github.com/gabrielconstantinogh-eng/mikrotik-manager) e [simulador](https://github.com/gabrielconstantinogh-eng/mikrotik-manager-simulator).

---

# Arquivo histórico integral — implantação inicial e etapas anteriores

# Configuração do servidor Ubuntu — MikroTik Manager

> Documentação operacional da preparação da VPS, instalação e publicação da API, banco de dados, HTTPS e renovação automática de certificados.
>
> **Implantação inicial:** 29/11/2026  
> **Última atualização:** 07/12/2026 — consolidação de throughput, resiliência e retenção (UTC−3)  
> **Servidor:** Ubuntu 24.04  
> **IP público:** `162.35.42.197`  
> **Diretório da API:** `/opt/mikrotik-manager/api`  
> **Serviços systemd:** `mikrotik-api.service`, `mikrotik-monitor.service`, `mikrotik-retention.service` e `mikrotik-retention.timer`


> **Nota de arquitetura:** a estrutura atual dos módulos está documentada na Parte V. Caminhos de arquivos e comandos das partes anteriores representam o estado histórico do projeto e devem ser adaptados antes de serem executados.

---

## 1. Objetivo e arquitetura implantada

A VPS hospeda a API REST do MikroTik Manager e o banco PostgreSQL. O aplicativo desktop Electron acessa a API por HTTPS. A API não fica exposta diretamente na interface pública: o processo Node.js escuta somente em `127.0.0.1:3000`, e o Nginx recebe as conexões externas nas portas 80 e 443 e encaminha as requisições para a API.

Fluxo de comunicação:

```text
Aplicativo Electron
       |
       | HTTPS — https://162.35.42.197
       v
Nginx — portas públicas 80/443
       |
       | proxy HTTP local
       v
API Node.js / Fastify — 127.0.0.1:3000
       |
       v
PostgreSQL
```

Responsabilidades:

- **Nginx:** ponto de entrada HTTPS, terminação TLS e proxy reverso.
- **Let's Encrypt / Certbot:** emissão e renovação automatizada do certificado TLS.
- **Node.js / Fastify:** execução da API.
- **systemd:** inicialização e supervisão do serviço da API.
- **PostgreSQL:** persistência dos dados.
- **Usuário Linux `mikrotik-api`:** conta de sistema usada para executar a API sem utilizar `root`.

## 2. Dados e decisões importantes

| Item | Configuração |
|---|---|
| Sistema operacional | Ubuntu 24.04 |
| IP público | `162.35.42.197` |
| Usuário de serviço | `mikrotik-api` |
| Diretório da aplicação | `/opt/mikrotik-manager` |
| Diretório da API | `/opt/mikrotik-manager/api` |
| Runtime Node.js observado | `v26.13.1` |
| Serviço systemd | `mikrotik-api.service` |
| Endereço interno da API | `127.0.0.1:3000` |
| Proxy reverso | Nginx |
| Banco | PostgreSQL |
| URL HTTPS da API | `https://162.35.42.197` |
| Diretório webroot ACME | `/var/www/letsencrypt` |
| Certificado de produção | `/etc/letsencrypt/live/162.35.42.197-prod/` |

O certificado de produção foi emitido para o próprio endereço IPv4 público, com o IP `162.35.42.197` no SAN (Subject Alternative Name). O cliente desktop utiliza esse endereço como base da API.

## 3. Conta de sistema e diretórios da aplicação

Foi criada uma conta de sistema dedicada chamada `mikrotik-api`, para que a API não precisasse ser executada como `root`.

O diretório de trabalho foi preparado em `/opt/mikrotik-manager`, com a API em `/opt/mikrotik-manager/api`.

Comandos usados na preparação do diretório e permissões:

```bash
mkdir -p /opt/mikrotik-manager/api
chown -R mikrotik-api:mikrotik-api /opt/mikrotik-manager
```

Para conferir a conta e as permissões:

```bash
id mikrotik-api
ls -ld /opt/mikrotik-manager
ls -ld /opt/mikrotik-manager/api
```

A conta `mikrotik-api` deve continuar sendo a proprietária dos arquivos que o serviço precisa ler ou executar. Não execute a API como `root` apenas para contornar problemas de permissão.

> O histórico disponível confirma a criação da conta e os comandos acima, mas não preserva a linha exata utilizada para criar o usuário. Por isso, ela não é reproduzida aqui como se fosse o comando original.

## 4. Node.js e dependências da API

No servidor, a versão do Node.js observada durante a implantação foi:

```text
v26.13.1
```

O projeto da API está em:

```text
/opt/mikrotik-manager/api
```

Para conferir o runtime e as dependências instaladas:

```bash
node --version
npm --version
cd /opt/mikrotik-manager/api
npm ls --depth=0
```

A API é executada pelo serviço `mikrotik-api.service`. Para operações de manutenção, entre no diretório da API e utilize a conta/permissões apropriadas.

> O registro das conversas não contém a sequência integral dos comandos de instalação do Node.js nem a saída de cada instalação de pacote. Esta documentação registra a versão efetivamente observada e os caminhos confirmados, sem presumir um método de instalação que não esteja comprovado.

## 5. PostgreSQL e estrutura inicial do banco

O PostgreSQL foi escolhido como banco definitivo da API. As migrations iniciais foram executadas e verificadas com sucesso durante a implantação.

O desenho inicial contemplou três tabelas e seus índices, conforme o planejamento realizado para a API. A execução das migrations foi validada pelo usuário, sem erros.

Para inspecionar o banco usando `psql`:

```sql
\dt
```

Para sair do `psql`:

```sql
\q
```

A conexão, o nome do banco, o nome do usuário PostgreSQL e as senhas não são repetidos nesta documentação porque esses valores não estão preservados no contexto consultado e não devem ser inventados. Consulte o arquivo de ambiente do serviço e a configuração PostgreSQL diretamente no servidor, sem compartilhar segredos em chats ou repositórios.

## 6. Chave de criptografia das credenciais dos equipamentos

A API utiliza uma chave de criptografia de equipamentos carregada pela variável de ambiente:

```text
EQUIPMENT_ENCRYPTION_KEY
```

Foi executada uma verificação local para confirmar que a variável estava definida, que o valor Base64 podia ser decodificado e que o resultado tinha o tamanho esperado para AES-256.

O resultado confirmado foi:

```text
OK: chave AES-256 válida e carregada.
```

Regras operacionais:

- A chave deve permanecer no ambiente privado da API.
- Não colocar a chave no código-fonte, em commits, em arquivos de documentação públicos ou em mensagens.
- Não substituir a chave em uma instalação já contendo credenciais criptografadas sem planejar a recriptografia dos dados.
- Não enviar o arquivo `.env` nem o valor da chave para terceiros.

A documentação registra o nome da variável e a validação realizada, mas deliberadamente não contém seu valor.

## 7. Serviço systemd da API

A API foi configurada como serviço systemd:

```text
mikrotik-api.service
```

O serviço foi observado ativo e em execução. A API utiliza o Node.js `v26.13.1` e fica em execução no servidor, sem depender de uma sessão SSH aberta.

Comandos operacionais:

```bash
sudo systemctl status mikrotik-api.service
sudo systemctl restart mikrotik-api.service
sudo systemctl stop mikrotik-api.service
sudo systemctl start mikrotik-api.service
```

Para consultar os logs recentes:

```bash
sudo journalctl -u mikrotik-api.service -n 100 --no-pager
```

Para acompanhar os logs em tempo real:

```bash
sudo journalctl -u mikrotik-api.service -f
```

Para confirmar se a unidade está habilitada na inicialização:

```bash
sudo systemctl is-enabled mikrotik-api.service
```

### 7.1 Escuta local da API

A API Fastify foi configurada para escutar apenas em:

```text
127.0.0.1:3000
```

Isso é intencional. A porta 3000 não precisa ficar aberta para a internet: somente o Nginx local encaminha as requisições para ela.

A exposição direta da porta 3000 deve ser evitada.

## 8. Verificação de portas e serviços

Durante a preparação do HTTPS, foi feita a verificação dos serviços e das portas em uso para evitar conflito com a API e com o Nginx.

Comandos úteis para inspeção:

```bash
sudo systemctl list-units --type=service --all | grep -Ei 'mikrotik|nginx'
sudo ss -ltnp
```

A verificação do serviço confirmou:

```text
mikrotik-api.service loaded active running Mikrotik Manager API
```

## 9. Nginx como proxy reverso

O Nginx foi instalado e configurado como ponto de entrada externo da API.

O arquivo de configuração do site é:

```text
/etc/nginx/sites-available/mikrotik-api
```

O site habilitado utiliza o link:

```text
/etc/nginx/sites-enabled/mikrotik-api
```

A configuração efetivamente implantada foi:

```nginx
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name 162.35.42.197;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/letsencrypt;
        default_type text/plain;
        try_files $uri =404;
    }

    location / {
        return 301 https://162.35.42.197$request_uri;
    }
}

server {
    listen 443 ssl;
    server_name 162.35.42.197;

    ssl_certificate /etc/letsencrypt/live/162.35.42.197-prod/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/162.35.42.197-prod/privkey.pem;

    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 10m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_connect_timeout 10s;
        proxy_send_timeout 60s;
        proxy_read_timeout 60s;
    }
}
```

### 9.1 Como a configuração funciona

- Requisições HTTP recebidas na porta 80 são redirecionadas para HTTPS.
- A exceção `/.well-known/acme-challenge/` permite que a autoridade certificadora valide o domínio/IP pelo método HTTP-01.
- Requisições HTTPS chegam à porta 443.
- O Nginx apresenta o certificado Let's Encrypt de produção.
- O tráfego é encaminhado internamente para `http://127.0.0.1:3000`.
- Os cabeçalhos `X-Real-IP`, `X-Forwarded-For` e `X-Forwarded-Proto` preservam informações da requisição original para a aplicação.

### 9.2 Validar e recarregar o Nginx

Sempre validar a configuração antes de recarregar:

```bash
sudo nginx -t
```

Se o teste passar:

```bash
sudo systemctl reload nginx
```

Para consultar o serviço:

```bash
sudo systemctl status nginx
```

## 10. Firewall

As portas públicas necessárias para a implantação foram liberadas no UFW:

- TCP 80 — HTTP e desafio ACME HTTP-01.
- TCP 443 — HTTPS da API.

A porta 3000 permanece interna, vinculada ao loopback.

Para conferir as regras:

```bash
sudo ufw status verbose
```

As regras registradas durante a implantação foram de liberação das portas 80 e 443. O acesso SSH também precisa permanecer permitido conforme a política de administração da VPS; não remova uma regra SSH ativa sem garantir outro acesso ao servidor.

## 11. Certificado TLS Let's Encrypt para o endereço IP

A implantação utilizou certificado Let's Encrypt emitido diretamente para o endereço IP público `162.35.42.197`.

O Certbot foi instalado via Snap. A versão observada foi:

```text
certbot 5.10.0
```

O perfil utilizado foi `shortlived`, apropriado para certificados de curta duração. O certificado emitido tem validade aproximada de 160 horas (cerca de seis dias).

### 11.1 Webroot do desafio ACME

O diretório utilizado pelo desafio HTTP-01 é:

```text
/var/www/letsencrypt
```

O Nginx serve os arquivos de validação em:

```text
http://162.35.42.197/.well-known/acme-challenge/
```

Esse caminho precisa continuar acessível pela porta 80 para permitir futuras renovações.

### 11.2 Certificado de produção

Os caminhos do certificado de produção são:

```text
/etc/letsencrypt/live/162.35.42.197-prod/fullchain.pem
/etc/letsencrypt/live/162.35.42.197-prod/privkey.pem
```

O certificado contém o endereço IP `162.35.42.197` como SAN e foi reconhecido como confiável pelo teste HTTPS feito no servidor.

Também foi criado um certificado de staging separado, com lineage:

```text
/etc/letsencrypt/live/162.35.42.197/
```

**Atenção:** o certificado de staging é apenas para testes. O Nginx de produção deve continuar apontando para `162.35.42.197-prod`, nunca para o lineage de staging.

### 11.3 Conferir o certificado instalado

```bash
sudo certbot certificates
```

Para inspecionar as datas e os nomes do certificado de produção:

```bash
sudo openssl x509 \
  -in /etc/letsencrypt/live/162.35.42.197-prod/fullchain.pem \
  -noout -subject -issuer -dates -ext subjectAltName
```

Na implantação, o certificado de produção estava válido até `2026-12-06`. Essa data é um registro histórico do momento da configuração; consulte o comando acima para saber a validade atual.

## 12. Renovação automática do certificado

Como o certificado de IP tem validade curta, a renovação automática foi configurada desde o início. Não se deve depender de renovação manual a cada seis dias.

O Certbot instalado via Snap disponibiliza o timer:

```text
snap.certbot.renew.timer
```

Para conferir o timer:

```bash
systemctl status snap.certbot.renew.timer
systemctl list-timers --all | grep certbot
```

A renovação do certificado e a atualização do Nginx são etapas distintas: após a emissão de um novo certificado, o Nginx precisa recarregar os arquivos atualizados.

### 12.1 Deploy hook para recarregar o Nginx

Foi criado o script:

```text
/etc/letsencrypt/renewal-hooks/deploy/reload-mikrotik-nginx
```

O hook verifica se a renovação corresponde ao lineage de produção, testa a configuração do Nginx e só então recarrega o serviço.

Conteúdo configurado:

```bash
#!/bin/sh

if [ "$RENEWED_LINEAGE" = "/etc/letsencrypt/live/162.35.42.197-prod" ]; then
    if nginx -t; then
        systemctl reload nginx
    fi
fi
```

O script deve ter permissão de execução. Para conferir:

```bash
sudo ls -l /etc/letsencrypt/renewal-hooks/deploy/reload-mikrotik-nginx
```

Se necessário, a permissão de execução pode ser aplicada com:

```bash
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-mikrotik-nginx
```

O hook foi testado durante a implantação, e a validação da configuração do Nginx foi bem-sucedida.

> O hook é executado após uma renovação bem-sucedida. Ele não substitui o timer do Certbot; os dois trabalham em conjunto.

## 13. Testes de saúde realizados

### 13.1 Saúde da API via HTTPS

Foi executado:

```bash
curl -i https://162.35.42.197/health
```

Resultado observado: HTTP `200`, com resposta indicando que o banco de dados estava conectado.

O teste foi feito **sem** `-k`, ou seja, a validação TLS do certificado foi realizada normalmente pelo cliente `curl`.

### 13.2 Proteção das rotas autenticadas

Foi executado:

```bash
curl -i https://162.35.42.197/equipments
```

Sem fornecer JWT, o resultado observado foi HTTP `401` com a mensagem:

```json
{
  "error": "Token inválido ou expirado."
}
```

Isso confirmou que a rota protegida não estava liberada anonimamente.

### 13.3 Estado do serviço

O serviço foi reiniciado e inspecionado com:

```bash
sudo systemctl restart mikrotik-api.service
sudo systemctl status mikrotik-api.service --no-pager
```

O serviço foi confirmado como `active (running)`.

## 14. Operação e manutenção diária

### Reiniciar a API

```bash
sudo systemctl restart mikrotik-api.service
```

### Verificar a API

```bash
sudo systemctl status mikrotik-api.service --no-pager
curl -i https://162.35.42.197/health
```

### Consultar logs da API

```bash
sudo journalctl -u mikrotik-api.service -n 100 --no-pager
```

### Verificar Nginx

```bash
sudo nginx -t
sudo systemctl status nginx --no-pager
```

### Verificar Certbot e renovação

```bash
sudo certbot certificates
systemctl list-timers --all | grep certbot
systemctl status snap.certbot.renew.timer --no-pager
```

### Conferir portas em escuta

```bash
sudo ss -ltnp
```

O estado esperado é que a API esteja escutando em `127.0.0.1:3000`, enquanto o Nginx atende externamente em 80 e 443.

## 15. Cuidados de segurança

1. **Não executar a API como root.** O serviço deve usar a conta dedicada `mikrotik-api`.
2. **Não expor a porta 3000 publicamente.** A API deve permanecer vinculada a `127.0.0.1`.
3. **Não desativar a validação TLS no cliente.** O certificado é confiável e o cliente deve validar a cadeia normalmente.
4. **Não usar o certificado de staging em produção.** O Nginx aponta para o lineage `162.35.42.197-prod`.
5. **Não remover o caminho ACME do Nginx.** Ele é necessário para o desafio HTTP-01 e para a renovação.
6. **Não esquecer a renovação automática.** O certificado é de curta duração; o timer Snap do Certbot e o deploy hook são essenciais.
7. **Proteger os segredos.** Arquivos de ambiente, senha do banco, JWT secret, chave de criptografia e credenciais não devem ser publicados.
8. **Não compartilhar saídas sensíveis.** Antes de enviar logs ou configurações, confira se não contêm tokens, senhas ou variáveis secretas.
9. **Validar o Nginx antes de recarregar.** Use `sudo nginx -t`.
10. **Manter backups.** Banco PostgreSQL e arquivos de configuração/certificados precisam fazer parte de uma estratégia de backup segura.

## 16. Checklist do estado implantado

- [x] Conta de sistema `mikrotik-api` criada.
- [x] Diretório `/opt/mikrotik-manager/api` preparado.
- [x] API Node.js/Fastify instalada no servidor.
- [x] PostgreSQL instalado e banco inicial configurado.
- [x] Migrations iniciais executadas e validadas.
- [x] Chave `EQUIPMENT_ENCRYPTION_KEY` validada como AES-256.
- [x] Serviço `mikrotik-api.service` configurado e ativo.
- [x] API vinculada a `127.0.0.1:3000`.
- [x] Nginx instalado e configurado como proxy reverso.
- [x] Portas 80 e 443 liberadas no firewall.
- [x] Certbot instalado via Snap.
- [x] Certificado Let's Encrypt de produção emitido para o IP.
- [x] Redirecionamento HTTP para HTTPS configurado.
- [x] Webroot ACME configurado.
- [x] Timer de renovação automática do Certbot habilitado.
- [x] Deploy hook para testar e recarregar o Nginx criado.
- [x] Endpoint `/health` validado via HTTPS.
- [x] Rota protegida `/equipments` confirmou resposta 401 sem JWT.

## 17. Pontos que devem ser confirmados em uma auditoria futura

Esta documentação consolida as informações preservadas nas conversas do projeto. Alguns detalhes de instalação não aparecem integralmente no histórico consultado e, por isso, não foram preenchidos por suposição.

Em uma auditoria futura, confirmar diretamente no servidor:

- Conteúdo atual da unidade `/etc/systemd/system/mikrotik-api.service` (ou o caminho indicado por `systemctl cat mikrotik-api.service`).
- Método exato de instalação do Node.js e configuração do repositório de pacotes.
- Nome do banco e usuário PostgreSQL utilizados pelo serviço.
- Conteúdo e permissões do arquivo de ambiente, sem divulgar seus valores.
- Regras completas do UFW, incluindo a regra SSH.
- Estado atual do timer Snap do Certbot e data de validade atual do certificado.
- Política e rotina de backup do PostgreSQL e dos arquivos de configuração.

Comandos de inspeção não destrutivos:

```bash
systemctl cat mikrotik-api.service
sudo systemctl status mikrotik-api.service --no-pager
node --version
npm --version
sudo ufw status verbose
sudo certbot certificates
systemctl list-timers --all | grep certbot
sudo nginx -t
sudo ss -ltnp
```

**Não copie valores secretos para esta documentação.** Se for necessário registrar nomes de variáveis ou caminhos, registre apenas os nomes e caminhos, nunca os respectivos valores.

---

## 18. Resultado

A VPS foi preparada para hospedar a API do MikroTik Manager com separação entre o serviço Node.js e a entrada pública HTTPS. O Nginx termina TLS e encaminha o tráfego para a API local; o PostgreSQL mantém os dados; o systemd mantém a aplicação em execução; e o Certbot renova o certificado de curta duração automaticamente, com um deploy hook que valida e recarrega o Nginx.

A API foi validada por HTTPS, o certificado foi aceito sem desabilitar a verificação TLS e uma rota protegida respondeu `401` quando chamada sem autenticação.

---

# Parte II — Diário de desenvolvimento de 05/12/2026

## 19. Escopo, contexto e ponto de partida

Sessão iniciada em 05/12 e concluída na madrugada de 06/12 (horário brasileiro, UTC−3). Os logs da VPS estão em UTC. A Parte I permanece como registro histórico da implantação de novembro; não representa uma nova auditoria de todos os serviços.

Repositórios:

- API: `gabrielconstantinogh-eng/mikrotik-manager-api`, branch `main`, diretório `/opt/mikrotik-manager/api`.
- Desktop: `gabrielconstantinogh-eng/mikrotik-manager`, branch `feature/winbox-auto-connect`.
- A referência anterior da API consultada durante a sessão foi `780b08cf6c69859088ec76bf4270871102ac9f0e`. O código de monitoramento foi desenvolvido localmente na VPS e ainda aguardava publicação no encerramento.
- Desktop: referência anterior `32f3c4da04231fb4e8916efc4c3df6840cb651bf`, migração do SQLite para a API centralizada.

A autenticação, CRUD de equipamentos, sessões com refresh/logout, credenciais AES-256-GCM e abertura automática do WinBox já constituíam a base anterior. O Electron Main gerencia tokens e credenciais; o renderer React não deve recebê-los. As migrations 001 e 002 contemplam usuários, equipamentos, auditoria e sessões. O banco local SQLite foi abandonado. A verificação de conectividade da aba Conexões continua sendo feita pelo notebook do técnico; o novo monitoramento é independente dessa aba.

Objetivo desta sessão: construir um mini-NOC que funcione continuamente na VPS, mesmo com todos os desktops desligados, capaz de acompanhar equipamentos, recursos, interfaces, links de internet, qualidade das conexões, túneis WireGuard e histórico de incidentes. A interface gráfica e notificações serão etapas posteriores.

## 20. Arquitetura do monitoramento

```text
MikroTiks RouterOS 7.20+
    | WireGuard hub-and-spoke + REST HTTPS :8443
    v
Monitoring Engine (Node.js, systemd)
    | recursos / interfaces / WAN / peers
    | processamento de estados e incidentes
    v
PostgreSQL <--- Retention Service (timer a cada 15 min)
    |
    v
Fastify API (endpoints de monitoramento ainda pendentes)
    | Nginx HTTPS + JWT
    v
Electron / React (página Monitoramento ainda pendente)
```

Separar coleta, API e retenção permite que a API responda aos técnicos sem executar sondagens sob demanda. O PostgreSQL é a fonte central dos dados. A VPS atua como hub WireGuard, com endereço 10.10.0.1; o laboratório residencial LAB-MIKROTIK utiliza 10.10.0.2 e o notebook Mint utiliza 10.10.0.3. A conectividade foi confirmada por ping. Não foi alterado o roteamento de produção. O laboratório possui somente uma WAN VIVO, portanto não permite homologar failover real entre operadoras.

## 21. REST RouterOS e segurança TLS

A porta 443 do roteador não foi reaproveitada: havia serviço de reverse proxy, e anteriormente a tentativa TCP nessa porta havia retornado connection refused. Foi escolhida a REST API HTTPS do RouterOS 7, via serviço `www-ssl` na porta 8443, distinta de `api-ssl` (8729). O serviço HTTP existente não foi desativado nesta etapa.

### 21.1 PKI privada

Foi criada uma CA privada para os equipamentos, independente do certificado Let's Encrypt público do Nginx.

| Item | Configuração registrada |
|---|---|
| Diretório PKI | `/etc/mikrotik-manager/pki` (root, 700) |
| Chave CA | `ca.key.pem`, RSA 4096, protegida por AES-256, 600 |
| Certificado CA | `ca.crt.pem`, 644, validade observada 05/12/2026 a 02/12/2036 |
| CA confiável para o serviço | `/etc/mikrotik-manager/trust/routeros-ca.crt.pem`, root:mikrotik-api, 640 |
| Diretório trust | 750 |
| Certificado do laboratório | RSA 2048, SHA-256, SAN IP 10.10.0.2, serverAuth, CA:FALSE, 365 dias |
| Diretório de emissão | `/etc/mikrotik-manager/pki/devices/10.10.0.2` |

A cadeia foi verificada com sucesso. O certificado e a chave do dispositivo foram preparados em PKCS#12 (`lab-mikrotik.p12`), transferidos e importados pelo WinBox. Nomes no RouterOS: `LAB-MIKROTIK-HTTPS` e `MIKROTIK-MANAGER-CA`. A remoção das cópias temporárias foi orientada, mas não confirmada. Não publicar chaves, PKCS#12, senhas ou material de emissão no Git. Planejar backup seguro/offline da CA e renovação dos certificados dos dispositivos.

Configuração registrada no laboratório:

```routeros
/ip service set [find where name="www-ssl"] port=8443 certificate=LAB-MIKROTIK-HTTPS address=10.10.0.1/32 disabled=no
```

Foi criado grupo e usuário `mkmanager-monitor`, restrito ao endereço 10.10.0.1/32. Políticas finais: `read,api,rest-api,test`. Somente `read,rest-api` retornava erro 500/not allowed (9); acrescentar `api` resolveu a leitura. `test` foi necessário para ping, com renovação da sessão do usuário para aplicar a permissão. Não foram concedidas políticas write, policy, sensitive ou reboot. A política test permite outras operações diagnósticas e merece revisão antes de produção.

### 21.2 Cliente REST

Arquivo `src/services/routerosRestClient.js`, CommonJS, usando HTTPS nativo, fs e net. Valida IPv4 no intervalo 10.10.0.2–254, porta válida, usuário sem dois-pontos e senha não vazia. Porta padrão 8443, timeout configurado de 10 s, resposta limitada a 5 MiB, TLS mínimo 1.2, CA privada e `rejectUnauthorized: true`. Autenticação Basic dentro do TLS; sem redirecionamento ou desativação da validação.

Operações GET permitidas: `/system/resource`, `/system/identity`, `/interface`, `/ip/address`, `/ip/route`, `/interface/wireguard`, `/interface/wireguard/peers`. POST `/ping` com destino permitido (8.8.8.8 ou 1.1.1.1), interface, endereço IPv4 de origem, count 3 e interval 300ms. O parâmetro routing-table foi rejeitado pelo equipamento e não integra a implementação atual.

Erros normalizados por código: AUTH_ERROR (401/403), HTTP_ERROR, TIMEOUT, RESPONSE_TOO_LARGE, INVALID_JSON e códigos de rede/TLS. Não registrar respostas brutas ou credenciais. Pendente: restringir propriedades WireGuard na própria consulta REST, pois a filtragem atual acontece após receber a resposta; avaliar `.proplist` e validar no RouterOS. Revisar também a validação de corpos no método request.

## 22. Banco de dados — migrations 003 a 007

As cinco novas migrations foram aplicadas no PostgreSQL da VPS. Não reaplicar manualmente em um banco que já as registrou. O repositório deve conter os SQLs de migration, não uma cópia dos dados reais.

| Versão | Finalidade |
|---|---|
| 003 | Configurações, interfaces, métricas e eventos de monitoramento |
| 004 | Estado persistente de incidentes e unicidade de eventos abertos |
| 005 | Agregações históricas de 5 minutos e 1 hora |
| 006 | Inventário de peers WireGuard |
| 007 | Métricas e agregações com escopo de peer |

### 22.1 Migration 003 — monitoring_settings, monitoring_interfaces, monitoring_metrics, monitoring_events

Aplicação registrada em 05/12 às 22:57:05 UTC. IDs BIGINT, referências ao equipamento com ON DELETE CASCADE e timestamps TIMESTAMPTZ. Interfaces e entidades dependentes usam chaves compostas para impedir associação a equipamento incorreto.

- `monitoring_settings`: equipamento como PK, enabled padrão false, rest_port 8443, username mkmanager-monitor, ciphertext/nonce/auth_tag BYTEA, intervalos de recursos/interfaces/links 30 s e WireGuard 60 s (mínimo 10 s), status unknown/online/offline/auth_error/tls_error/api_error, last_check_at, last_success_at, last_error, created_at/updated_at. Restrições de porta, credenciais completas (nonce 12 bytes, tag 16), senha obrigatória quando habilitado. Índice parcial para habilitados.
- `monitoring_interfaces`: id, equipment_id, routeros_id, name, comment, type, classification (unclassified, wan_primary, wan_secondary, lan, vlan, wireguard, other), running, disabled, present, alerts_enabled, rx_bytes/tx_bytes/rx_errors/tx_errors NUMERIC(20,0), first_seen_at/last_seen_at. Unicidade por equipamento e ID RouterOS; classificação e alertas preservados durante redescoberta.
- `monitoring_metrics`: id, equipment_id, interface_id opcional, metric_type, value DOUBLE PRECISION, unit, collected_at. Índices por equipamento/tipo/data, interface/tipo/data e data para retenção. Peer_id acrescentado posteriormente.
- `monitoring_events`: id, equipment_id, interface_id opcional, event_type, severity info/warning/critical, message, details JSONB, started_at, resolved_at, created_at. Resolução não pode anteceder início. Índices de histórico e eventos abertos.

Triggers de updated_at nas tabelas mutáveis. Exclusão definitiva do equipamento pode apagar o histórico por cascade; política de arquivamento ainda precisa ser definida.

### 22.2 Migration 004 — monitoring_event_state

Estado persistente por equipamento/interface e tipo de evento: confirmed_state unknown/healthy/failed, pending_state healthy/failed ou nulo, consecutive_count, pending_since, last_observation_at, created_at/updated_at. Restrições garantem coerência entre estado pendente, contador e timestamps. Índices únicos parciais separados para escopo equipamento e interface, tanto para estado quanto para eventos abertos. Evita duplicar incidentes ativos após reinícios.

### 22.3 Migration 005 — monitoring_metric_rollups

Campos: id, equipment_id, interface_id opcional, metric_type, unit, resolution_seconds (300 ou 3600), bucket_start, sample_count BIGINT positivo, value_sum/min/max DOUBLE PRECISION finitos, first_sample_at/last_sample_at, created_at/updated_at. Restrições de alinhamento do bucket, limites das amostras e min <= max. Índices únicos parciais por escopo e índice de retenção por resolução/data. Média calculada por soma/contagem, nunca média simples de médias de buckets com contagens diferentes.

### 22.4 Migration 006 — monitoring_wireguard_peers

Aplicada em 06/12 às 02:30:50.420 UTC. Campos: id, equipment_id, interface_id, routeros_id, public_key, name, comment, allowed_addresses TEXT[], endpoint_address/port, current_endpoint_address/port, persistent_keepalive_seconds, last_handshake_at, handshake_age_seconds, rx_bytes/tx_bytes NUMERIC(20,0), disabled, present, alerts_enabled (false por padrão), status (active/stale/never_connected/disabled/unknown), first_seen_at/last_seen_at, created_at/updated_at. Identidade única por equipamento/interface/chave pública; FK composta para interface. Restrições de portas, valores não negativos e identificação não vazia. Não armazena chave privada ou preshared key. Peers ausentes permanecem no inventário com present=false e status unknown.

### 22.5 Migration 007 — escopo peer no histórico

Aplicada em 06/12 às 02:35:57.658 UTC, com timer de retenção interrompido durante a mudança e lock transacional 704005. Acrescenta peer_id BIGINT opcional a monitoring_metrics e monitoring_metric_rollups. Peer exige interface; FK composta (equipment_id, interface_id, peer_id) referencia o peer correspondente. Índices para consultas por peer e tipo/data/resolução. Unicidade de rollups passa a separar três escopos: equipamento (interface nula), interface (interface presente e peer nulo), peer (peer presente). Timer reativado após validação.

## 23. Repositório de configurações e credenciais

`src/modules/monitoring/monitoringRepository.js` implementa validateEquipmentId (BIGINT positivo), validateHost (rede autorizada), saveSettings, getSettings, listEnabledEquipments e getMonitoringCredentials. As credenciais dedicadas são criptografadas com o serviço AES-256-GCM existente; a leitura pública expõe somente has_password, nunca a senha. O coletor obtém a senha descriptografada internamente. As alterações usam transação e locks de linhas.

O equipamento de laboratório, ID 1, nome cadastrado TESTE 1, identidade RouterOS LAB-MIKROTIK, foi habilitado para coleta. O SELECT do Scheduler retorna `e.id AS equipment_id`, não `id` — detalhe que foi determinante na correção final.

Pendência antes de expor saveSettings via API: o INSERT com ON CONFLICT pode violar a restrição de senha obrigatória antes do UPDATE quando enabled=true e uma senha existente é omitida. Reutilizar os três campos criptografados existentes de forma coerente ou separar INSERT/UPDATE. Definir semântica PUT/PATCH, auditoria e tratamento de alterações concorrentes de configuração.

## 24. Coletores de recursos e interfaces

### 24.1 resourceCollector.js

Local: `src/modules/monitoring/collectors/resourceCollector.js`. Consulta `/system/resource`, normaliza números e uptime RouterOS (semanas/dias/horas/minutos/segundos), calcula uso de memória e disco e persiste dez métricas em transação com verificação de monitoramento habilitado.

| Métricas | Unidade |
|---|---|
| cpu_load, memory_usage, disk_usage | percent |
| memory_total, memory_free, memory_used | bytes |
| disk_total, disk_free, disk_used | bytes |
| uptime | seconds |

O laboratório foi identificado como hEX lite, mipsbe, RouterOS 7.22.2. Metadados como modelo, arquitetura, versão, plataforma e CPU são normalizados, mas ainda não têm persistência histórica dedicada. Logs finais: CPU variável em torno de 1–6%, RAM aproximadamente 63%.

### 24.2 interfaceCollector.js

Consulta `/interface`, valida array não vazio, identificadores únicos, booleanos e contadores; atualiza inventário em transação. Mantém first_seen_at, classificação e configuração de alertas. Interfaces não retornadas ficam present=false e running=false, sem exclusão automática. Contadores de 64 bits são preservados como strings/NUMERIC para evitar perda de precisão no cálculo de diferenças.

Resultado real: 8 interfaces, 4 running, 4 não running. ether1 (MODEM VIVO), bridge-LAN, lo e wg-ubuntu estavam running; ether2–ether5 não estavam. ether1 foi classificada wan_primary, com alertas habilitados. A reutilização de IDs internos RouterOS merece revisão futura.

## 25. Monitoramento WAN: descoberta, tráfego e sondagens

### 25.1 linkDiscoveryService.js

Consulta endereços IPv4, rotas e interfaces em paralelo. Relaciona rotas default 0.0.0.0/0 à interface por gateway/immediate-gw, prioriza rota ativa e menor distância, considera routing table e exclui rotas desabilitadas. Seleciona origem apenas quando existe exatamente um IPv4 elegível. Estados de descoberta: missing, disabled, interface_down, interface_unknown, no_ipv4, ambiguous_ipv4, no_default_route, ready. readyForProbe somente quando ready.

No laboratório: ether1, origem 192.168.15.200, gateway 192.168.15.1, immediate-gw 192.168.15.1%ether1, tabela main, distância 1, rota ativa. A rede tem uma única WAN. O campo `pathVerified` permanece false por decisão de segurança: selecionar interface/origem no ping não comprova isolamento de rota entre operadoras.

### 25.2 linkCollector.js — taxas de tráfego

Mantém amostras anteriores em memória por equipamento/interface. Calcula diferença dos contadores com BigInt, multiplica por 8 e divide pelo intervalo real em segundos, arredondando a duas casas. Primeira amostra, reset de contador, intervalo inválido, ausência ou estado não operacional não produzem taxa. Limites de atualidade e intervalo máximo baseados no intervalo de interfaces (2x e 3x). Persiste rx_rate e tx_rate em bps. Reiniciar o processo perde a amostra anterior em memória, portanto a primeira coleta de tráfego WAN não gera taxas.

### 25.3 linkProbeService.js

Dois destinos fixos, 8.8.8.8 e 1.1.1.1, três pacotes por destino, intervalo 300ms. Interpreta a última linha acumulada do ping, exige sent=3 e received entre 0 e 3, converte tempos s/ms/us/ns em ms. Latência média combinada ponderada pelos pacotes recebidos. Estado da sondagem online quando 6/6, degraded quando perda parcial, offline quando zero recebidos, unknown quando alguma sondagem não é válida. Falha da API não é equivalente a perda de todos os pacotes.

Métricas: probe_latency_avg (ms), probe_packet_loss (percent), probe_packets_sent e probe_packets_received (packets). A coleta integrada combina descoberta, tráfego e sondagem, retornando operationalStatus, internetStatus, pathVerified, taxas, latência, perda e timestamp. Sondagens válidas reais tiveram 6/6, 0% de perda e latência média em torno de 5–6 ms. Perda total foi testada por simulação, não desconectando a WAN.

**Limitação deliberada:** probeStatus pode ser online, mas internetStatus permanece unknown enquanto pathVerified=false. Não atribuir indisponibilidade a uma operadora nem calcular SLA definitivo sem homologação multi-WAN. Não alterar rotas, regras ou tabelas de produção para contornar essa limitação sem planejamento e aprovação.

## 26. Incidentes e máquina de estados

### 26.1 eventStateMachine.js

Máquina de estados pura, com confirmação padrão após duas observações consecutivas de falha ou recuperação. Ignora timestamps duplicados/anteriores, limpa confirmação pendente em estado unknown ou intervalo excessivo, preserva estado confirmado e incidente aberto durante observação desconhecida. maxGapMs padrão 120000. A data efetiva do incidente é a primeira observação da sequência confirmada, não a segunda. Retorna state, transition (open/resolve/none) e ignored.

### 26.2 equipmentEventService.js

Tipos: equipment_unreachable (critical), equipment_auth_error, equipment_tls_error e equipment_api_error (warning). Equipamento online é observação saudável para todos; falha correspondente é failed; outras falhas são unknown. Transação com lock de configuração e estado, upsert de estado, abertura idempotente e resolução do evento. Logs incluem ID, tipo e duração.

Teste de integração PostgreSQL simulou incidente de 120 s, com rollback para não poluir o histórico real. Quatro estados saudáveis observados em execução normal.

### 26.3 linkEventService.js

Tipos: link_interface_down, link_internet_down, perda parcial e latência elevada. Confirmação em duas observações, limiar de perda 20%, latência elevada >=150 ms e recuperação <=100 ms (histerese). Interface down/up é avaliada independentemente de prova de rota. Eventos de internet, perda e latência exigem interface up, pathVerified=true e observação coerente. Ausência, desabilitação ou alertas desligados não confirmam incidentes. Perda total não confirma simultaneamente perda parcial/latência alta.

Teste real de persistência com observações simuladas e rollback: rota não verificada não abriu incidente ISP; duas observações down abriram incidente físico; nova falha não duplicou; unknown preservou; duas observações up resolveram com 120 s de duração. Não houve desconexão física do equipamento. No laboratório, estado físico saudável e três estados de qualidade/internet unknown; nenhum incidente real aberto no momento observado.

Pendências: distinguir erros internos de banco/configuração de erros de API RouterOS, tornar atualização de status e eventos atomicamente coerentes, usar timestamp efetivo de interface para evitar reconfirmar amostra antiga e contabilizar lacunas de observação antes de SLA/MTBF/MTTR definitivos.

## 27. Monitoring Engine e agendamento

Arquivos `src/monitor.js` e `src/modules/monitoring/monitoringScheduler.js`. Processo independente da API, carrega dotenv, testa PostgreSQL com SELECT 1, inicia Scheduler e encerra ordenadamente no SIGTERM, aguardando ciclo atual e fechando pool. Pool PostgreSQL max 10 por processo, timeout de conexão 5 s, idle 30 s.

Scheduler mantém Map por equipamento, remove entradas de equipamentos desabilitados, executa até três equipamentos simultaneamente, com coletores sequenciais por equipamento. Novo tick 5 s após conclusão do anterior; não é um cron de horário fixo. Agendamento por conclusão da última coleta: recursos/interfaces/links 30 s, WireGuard 60 s. Recursos e interfaces atualizam status geral; falha de comunicação/autenticação/TLS evita segunda tentativa imediata. Links e WG dependem de status online recente. Eventos de link recebem unknown quando não há observação válida. O Scheduler não possui ainda lock global entre instâncias.

### 27.1 Unidade systemd implantada

Caminho `/etc/systemd/system/mikrotik-monitor.service`. Habilitada e iniciada em 05/12 às 23:44 UTC. Configuração registrada (reconstituição operacional; conferir unidade real antes de reinstalar):

```ini
[Unit]
Description=Mikrotik Manager Monitoring Engine
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=simple
User=mikrotik-api
Group=mikrotik-api
WorkingDirectory=/opt/mikrotik-manager/api
ExecStart=/usr/bin/node /opt/mikrotik-manager/api/src/monitor.js
Environment=NODE_ENV=production
Restart=on-failure
RestartSec=10s
TimeoutStopSec=45s
KillSignal=SIGTERM
MemoryAccounting=true
MemoryHigh=192M
MemoryMax=256M
CPUAccounting=true
CPUQuota=50%
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
UMask=0077
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

VPS observada: RAM 1,9 GiB, aproximadamente 1 GiB disponível, swap 1 GiB, disco 38 GiB com 30 GiB disponíveis. Log de encerramento de uma instância do monitor mostrou pico de memória 27,5 MiB. Não é teste de capacidade para todos os clientes. Limites systemd do Node não limitam diretamente o PostgreSQL.

## 28. Retenção e agregação histórica

`src/modules/monitoring/metricRetentionService.js` e `src/retention.js`. Política:

| Camada | Resolução | Prazo |
|---|---|---|
| monitoring_metrics | amostra original | 7 dias |
| monitoring_metric_rollups | 300 s | 90 dias |
| monitoring_metric_rollups | 3600 s | 365 dias |
| monitoring_events | incidente | sem expiração automática implementada |

Cutoffs alinhados ao início de buckets UTC (300/3600 s). Validação de prazos positivos e crescentes; lote padrão 10.000, máximo 50.000; 10 lotes por etapa, máximo configurável 100. Lock advisory de sessão 704005 impede retenções concorrentes. Cada lote usa transação, lock_timeout 5 s, statement_timeout 60 s. Em falha, rollback e descarte de conexão quando necessário; unlock no finally.

O SQL seleciona e remove amostras elegíveis e agrega por equipamento/interface/peer, tipo, unidade e bucket. Upsert soma contagens e valores, preserva mínimos/máximos e primeiro/último timestamp. A operação é atômica: não apaga amostra sem consolidar. A segunda etapa agrega buckets de cinco minutos em horários; a terceira remove horários expirados. Se etapa raw atingir limite de lotes, etapas posteriores são ignoradas (raw_backlog); se cinco minutos atingir limite, expiração horária é ignorada (five_minute_backlog). Evita expirar dados enquanto há consolidação anterior pendente. O limite atingido pode ser conservador mesmo quando o último lote esgota os dados.

Média = value_sum/sample_count. Perda agregada deve usar totais enviados/recebidos de períodos correspondentes, não média simples de porcentagens. A média de latência histórica por sondagem não é necessariamente ponderada por pacote. Contadores acumulados RX/TX não devem ser somados para obter volume transferido; DOUBLE PRECISION pode perder precisão em contadores grandes. Autovacuum reutiliza espaço, sem garantir redução imediata do arquivo físico.

### 28.1 Serviço e timer

Instalados em 06/12 às 02:27:36 UTC. Configuração registrada, conferir unidade real antes de reinstalar:

```ini
# /etc/systemd/system/mikrotik-retention.service
[Unit]
Description=Mikrotik Manager Metric Retention
After=postgresql.service
Requires=postgresql.service

[Service]
Type=oneshot
User=mikrotik-api
Group=mikrotik-api
WorkingDirectory=/opt/mikrotik-manager/api
ExecStart=/usr/bin/node /opt/mikrotik-manager/api/src/retention.js
Environment=NODE_ENV=production
TimeoutStartSec=600
TimeoutStopSec=30
Nice=10
MemoryHigh=128M
MemoryMax=192M
CPUQuota=25%
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
UMask=0077
```

```ini
# /etc/systemd/system/mikrotik-retention.timer
[Unit]
Description=Mikrotik Manager Metric Retention Timer

[Timer]
OnCalendar=*:0/15
Persistent=true
AccuracySec=30s
Unit=mikrotik-retention.service

[Install]
WantedBy=timers.target
```

O timer executa a cada 15 minutos. O serviço oneshot pode aparecer inactive entre execuções, o que é normal. CLI testa conexão, registra contagens e duração/limites conforme implementação, encerra pool e retorna falha em erro. Melhorar logs para explicitar etapas ignoradas.

### 28.2 Validação da migration 007 e retenção

148 testes aprovados antes da integração final de taxas WG. Teste de integração com tabelas temporárias LIKE INCLUDING ALL (sem FKs/triggers) usou seis amostras antigas, lotes de dois e três escopos. Resultado horário: equipamento soma 10/contagem 1; interface soma 20/contagem 1; peer 1 soma 70/contagem 2, min 30/max 40; peer 2 soma 300/contagem 2, min 100/max 200. Reexecução não alterou resultados. Sessão temporária descartada. Teste não substitui validação de FKs no esquema real nem de carga prolongada. Timer reativado e confirmado active.

## 29. WireGuard Collector

`src/modules/monitoring/collectors/wireguardCollector.js`. Consulta peers, normaliza exclusivamente campos permitidos, valida ID, interface, chave pública Base64 canônica de 32 bytes não nula, estado administrativo, portas, contadores, endereços permitidos e duração. Rejeita respostas não-array e identidades duplicadas. Chave privada e preshared key não são persistidas. A resposta REST bruta ainda pode conter campos não necessários: restringir na origem antes de produção.

Classificação: disabled se peer ou interface desabilitada; active se handshake válido com idade <=180 s; stale se superior; unknown se idade inválida/ausente. never_connected está previsto no esquema, mas não é inferido atualmente. Handshake stale não prova túnel indisponível, especialmente sem tráfego. Confirmar semântica de 0/0s do RouterOS antes de classificar peer nunca conectado.

A coleta usa transação, lock de monitoring_settings habilitado, interfaces presentes type='wg', identidade por interface/chave pública, lock da amostra anterior e upsert. Preserva first_seen_at e alerts_enabled, atualiza last_seen_at, rejeita observações fora de ordem; peers ausentes ficam present=false/status unknown. Interface não descoberta aborta a transação. O inventário foi validado duas vezes sem duplicatas: peer 1, interface wg-ubuntu (id 8), nome peer1, ativo, keepalive 25 s, handshake observado 21 s, alertas false.

### 29.1 Histórico de métricas

| Tipo | Unidade |
|---|---|
| wireguard_rx_bytes | bytes |
| wireguard_tx_bytes | bytes |
| wireguard_handshake_age | seconds |
| wireguard_rx_rate | bps |
| wireguard_tx_rate | bps |

storePeerMetrics insere via UNNEST de arrays, dentro da mesma transação do inventário. Taxa = (contador atual − anterior) × 8 / segundos reais decorridos, com diferença BigInt e arredondamento a duas casas. Não produz taxa se contador ausente, decrescente, intervalo inválido ou superior a três intervalos configurados, peer anterior ausente ou estado disabled. A amostra anterior vem do PostgreSQL, portanto pode sobreviver a reinício se ainda válida. Não detecta todo reset se novo contador já ultrapassou o antigo; validar limite uint64 e tratamento de reboot posteriormente.

### 29.2 Integração e correções finais

A primeira execução dos testes falhou com ReferenceError: calculateRate is not defined. Corrigida importação no arquivo tests/monitoring/wireguardCollector.test.js e conferida exportação. Após isso, 157 testes passaram, mas não havia logs WG e consulta de métricas por peer retornava vazia.

A revisão dos três arquivos locais identificou:

1. Scheduler usava equipment.id, inexistente no retorno de listEnabledEquipments; PostgreSQL recebia parâmetro nulo e não encontrava configuração. Corrigido para id = String(equipment.equipment_id), tanto na consulta quanto em collectWireGuard(id).
2. Retorno antecipado considerava somente recursos/interfaces/links. wireguardDue passou a ser calculado antes do retorno e incluído na condição, permitindo execução independente.
3. Validade do status dos links multiplicava intervalos já em ms por 3000. Corrigida para 3, reduzindo janela de 25 h para 90 s com intervalo nominal de 30 s. WG usa a mesma regra Math.max(30000, Math.min(resourceInterval, interfaceInterval) * 3).
4. Adicionados logs explícitos de coleta WG ignorada, status e atualidade; logs de sucesso padronizados com contagem de peers/estados/métricas. schedule.wireguard atualizado no finally.

Não foi necessário alterar banco, migrations ou configuração RouterOS para corrigir o Scheduler. Após node --check, npm test e restart, logs UTC de 06/12:

```text
03:19:13.680Z TESTE 1 | WireGuard: 1 peers | 1 ativos | 0 stale | 0 desabilitados | 0 desconhecidos | 3 métricas
03:20:21.135Z TESTE 1 | WireGuard: 1 peers | 1 ativos | 0 stale | 0 desabilitados | 0 desconhecidos | 5 métricas
```

Intervalo real 67,455 s, compatível com agendamento nominal de 60 s mais tempo de execução/ticks. Logs emitidos após commit indicam persistência bem-sucedida de três e cinco métricas. Não foi repetida consulta SQL dos valores individuais após a correção. Testes de regressão do Scheduler ainda não foram adicionados; a suíte existente não detectou a integração incorreta.

## 30. Operação diária e recuperação de contexto

Comandos de inspeção (não alteram roteamento ou banco):

```bash
cd /opt/mikrotik-manager/api
sudo systemctl is-active mikrotik-api.service mikrotik-monitor.service mikrotik-retention.timer
sudo systemctl is-enabled mikrotik-monitor.service mikrotik-retention.timer
sudo journalctl -u mikrotik-monitor.service -n 40 --no-pager
sudo journalctl -u mikrotik-retention.service -n 30 --no-pager
systemctl list-timers --all | grep mikrotik
npm test
```

Reiniciar somente o monitor após alterações nos coletores, com sintaxe/testes aprovados:

```bash
set -o pipefail
node --check src/modules/monitoring/monitoringScheduler.js && \
npm test | tail -n 9 && \
sudo systemctl restart mikrotik-monitor.service
```

Inspeção segura de histórico WG, sem retornar credenciais:

```bash
sudo -u mikrotik-api node <<'NODE'
require('dotenv').config();
const pool = require('./src/config/database');
async function main() {
    const result = await pool.query(`
        SELECT peer_id, metric_type, ROUND(value::NUMERIC, 2) AS value,
               unit, collected_at
        FROM monitoring_metrics
        WHERE peer_id IS NOT NULL
        ORDER BY collected_at DESC, metric_type LIMIT 15
    `);
    console.table(result.rows);
}
main().catch(error => {
    console.error(error.code ?? 'DATABASE_ERROR');
    process.exitCode = 1;
}).finally(() => pool.end());
NODE
```

Para verificar migrations, consultar schema_migrations em sessão PostgreSQL autorizada. Não executar SQL de instalação novamente por rotina. Para manutenção de unidades, usar systemctl cat e daemon-reload somente após alterações de unidade. Para mudança de esquema que afete retenção, interromper timer e aguardar serviço oneshot terminar antes da migration; reativar após validação. Não parar serviços desnecessariamente.

## 31. Estado final, evidências e pendências

Última suíte: 157 testes, 157 aprovados, 0 falhas, 0 cancelados/ignorados/todo, 1013,843705 ms. API, monitor e timer foram observados ativos. Coletas reais de recursos, interfaces, sondagens e WG confirmadas. Incidentes e retenção testados com dados simulados/temporários; não houve teste de indisponibilidade física nem multi-WAN. Não confundir serviço ativo com monitoramento de todos os equipamentos homologado.

- [x] REST HTTPS RouterOS com CA privada e usuário dedicado.
- [x] Migrations 003–007 aplicadas.
- [x] Coletores de recursos, interfaces, WAN e WG.
- [x] Máquina de estados e serviços de incidentes de equipamento e WAN.
- [x] Retenção em três escopos e timer automático.
- [x] Correção de integração do Scheduler e coleta WG periódica observada.
- [ ] Testes de regressão Scheduler, incluindo equipamento_id, execução somente WG, status antigo e skip.
- [ ] Restringir propriedades REST WireGuard na origem; revisar permissões e limpeza de material PKI temporário.
- [ ] Verificar atualidade das interfaces WG e observações WAN; não reutilizar amostra antiga como confirmação nova.
- [ ] Proteção contra instâncias concorrentes do Scheduler, consistência de configuração durante coleta e status/eventos.
- [ ] Corrigir saveSettings para senha omitida; auditoria e validação de configuração.
- [ ] Endpoints REST autenticados de monitoramento, com paginação, limites, filtros e sem credenciais.
- [ ] Página Monitoramento no Electron/React, via Main/preload, gráficos e inventário.
- [ ] Incidentes WG com semântica de handshake/atividade adequada; notificações Telegram.
- [ ] Homologação multi-WAN em ambiente real autorizado, isolamento de caminho, perda/latência/failover e SLA com lacunas explícitas.
- [ ] Política de backup/restauração PostgreSQL, CA, configuração e segredos; revisar isolamento de peers/firewall e renovação de certificados.
- [ ] Confirmar renovação atual do certificado público Let's Encrypt (a data da Parte I é histórica).

Próxima sessão: iniciar pelos testes de regressão e endurecimento pendentes antes de disponibilizar endpoints de monitoramento. Projetar leituras de inventário, estado atual, métricas por intervalo/resolução e incidentes, depois configuração auditada. Não abrir alertas ISP enquanto pathVerified=false. Não alterar roteamento nem desconectar cabos no laboratório residencial.

## 32. Versionamento e publicação do marco

O Git deve receber código, migrations, testes, package.json/lock e documentação. Não recebe o banco em execução, dados reais, arquivos de ambiente, certificados/chaves privadas ou dumps. As unidades em /etc ficam fora do repositório; estão documentadas aqui, podendo futuramente ser versionadas como templates sem segredos.

O .gitignore remoto consultado protege .env, .env.* (exceto .env.example) e node_modules, mas não garante exclusão de todo material PKI/dumps. Conferir também arquivos já rastreados. O package.json remoto consultado ainda tinha script de teste placeholder; a versão local usa node --test. Isso confirma a necessidade de publicar o trabalho local, não sobrescrevê-lo com a versão remota.

Salvar este arquivo no repositório da API com o nome de README já adotado (respeitar maiúsculas/minúsculas). Conferir git status, branch main, destino origin, diff e lista de arquivos preparados antes do commit. Preferir staging explícito dos arquivos de código e migrations; não usar git add -f para segredos. Mensagem proposta:

```text
feat(monitoring): implement autonomous RouterOS monitoring engine

- Add secure RouterOS REST client and encrypted monitoring settings
- Add migrations 003-007 for inventory, metrics, events and WireGuard peers
- Collect resources, interfaces, WAN traffic, probes and WireGuard metrics
- Persist incident state and aggregate historical metrics with retention
- Fix independent WireGuard scheduling and observation freshness units
- Add automated tests and document VPS deployment and monitoring operations
```

Publicar com git push origin main, sem force. Não executar pull destrutivo, reset ou checkout para resolver divergência. Se houver commits remotos novos, revisar antes de integrar. O commit/push ainda não foi confirmado neste registro. Nenhum dado do PostgreSQL é enviado pelo push; recuperação em outra VPS exige migrations e, se necessário, backup criptografado separado.

## 33. Fontes e limites desta atualização

Base: README fornecido de 29/11, histórico disponível das conversas do projeto, registros de terminal e código integral de Scheduler, WireGuard Collector e Repository apresentados no encerramento, além da consulta ao .gitignore e package.json da branch main da API no GitHub. Os demais módulos são descritos conforme registros de desenvolvimento disponíveis, não como nova inspeção de cada arquivo local. Configurações systemd acima são reconstruções dos parâmetros registrados, não cópias recém-extraídas da VPS. Não foram inventados comandos históricos de emissão de certificados nem nomes de arquivos SQL não confirmados. Nenhum segredo foi incluído. A publicação e as pendências devem ser confirmadas na próxima sessão.

---

# Parte III — Diário de desenvolvimento de 06/12/2026

> **Marco:** testes de regressão e endurecimento do backend, antes dos endpoints REST de monitoramento.
>
> **Data:** 06/12/2026, sessão noturna (UTC−3). Os registros da VPS após 21h aparecem em 07/12/2026 no fuso UTC.
>
> **Base versionada:** `4af6ad06bab7ed4d94040f1b486aacc13b9292ea`, branch `main`, repositório `gabrielconstantinogh-eng/mikrotik-manager-api`.
>
> **Estado:** 203 testes aprovados; validações reais de REST WireGuard, preservação de credencial e exclusividade PostgreSQL aprovadas. Serviço reiniciado; primeiro ciclo da nova versão ainda precisa ser observado no journal. Commit desta sessão ainda não confirmado.

## 34. Contexto e objetivo da sessão

A Parte II registra o estado histórico da implantação, com 157 testes e sete migrations. O commit de encerramento foi efetivamente publicado no GitHub em 06/12/2026 às 00:38:23 (UTC−3), sob o título `feat(monitoring): implementa motor autônomo de monitoramento RouterOS`. A publicação foi conferida: 29 arquivos alterados, migrations 003–007, coletores, serviços, testes, README e correções do Scheduler.

Na retomada, foram consultados diretamente o README e os módulos da branch `main`. O trabalho desta sessão foi realizado nos arquivos locais da VPS, sem substituir as edições por uma versão antiga do remoto. O objetivo não foi criar novos endpoints, e sim diminuir o risco de regressões, exposição de propriedades sensíveis, observações fora de ordem, processos duplicados e falhas de atualização de credenciais.

O plano adotado teve cinco etapas:

| Etapa | Escopo | Testes após a etapa |
|---|---|---:|
| Base da Parte II | Engine, coletores, eventos, retenção | 157 |
| 1 | Regressão do Scheduler e injeção de dependências | 169 |
| 2 | Restrições REST WireGuard e validação de respostas | 176 |
| 3 | Integridade temporal WAN e WireGuard | 184 |
| 4 | Exclusividade do monitor e consistência status/incidentes | 193 |
| 5 | Preservação da credencial no Monitoring Repository | 203 |

Foram acrescentados 46 testes (29,3% de aumento no número de testes), sem alterar o esquema do PostgreSQL ou instalar novas dependências npm. Essa contagem não equivale a uma medição percentual de cobertura de código. O runtime observado continuou sendo Node.js v26.13.1; os testes usam `node:test` e `node:assert/strict`.

O monitor existente permaneceu em execução enquanto o código era editado. Não foram alterados roteamento, regras de firewall, cabos, usuários ou permissões do MikroTik residencial nesta sessão. A aplicação desktop não foi modificada. A homologação multi-WAN continua dependente de ambiente real autorizado.

## 35. Etapa 1 — Testes de regressão do Monitoring Scheduler

### 35.1 Motivação e desenho

Na sessão anterior, todos os 157 testes passavam, mas a integração WireGuard falhou porque o Scheduler utilizava `equipment.id` em vez de `equipment.equipment_id` e o retorno antecipado não considerava o agendamento WireGuard. Também havia uma multiplicação de milissegundos por 3000 na janela de validade WAN, quando o correto era por 3. Esses erros foram corrigidos no commit base; faltavam testes capazes de detectá-los caso voltassem.

Em `src/modules/monitoring/monitoringScheduler.js`, o construtor passou a receber `dependencies = {}` e a inicializar `this.dependencies` com as implementações reais como padrão. As substituições recebidas são utilizadas apenas quando fornecidas, permitindo instanciar o Scheduler em testes sem depender do PostgreSQL ou RouterOS.

Dependências injetáveis: `pool`, `listEnabledEquipments`, `collectResources`, `collectInterfaces`, `collectLinks`, `collectWireGuard`, `processEquipmentObservation`, `processLinkObservation`. As chamadas passaram a usar `this.dependencies`. O ponto de entrada de produção continua criando `new MonitoringScheduler()` sem argumentos.

O arquivo `tests/monitoring/monitoringScheduler.test.js` foi criado com relógio simulado (`t.mock.timers.enable({ apis: ['Date'], now: NOW })`), inventário fictício de equipamento `42`, pool simulado e coletores simulados. Não é necessário esperar 30 ou 60 segundos em tempo real.

### 35.2 Falha encontrada durante a implementação

A primeira execução da suíte apresentou 11 falhas entre os 12 novos cenários. O único novo teste que passou era o que não acessava dependências. O teste de execução exclusiva WireGuard esperava receber o ID `'42'`, mas a lista de chamadas ficou vazia. Outros testes receberam `COLLECTION_ERROR` em vez do resultado simulado; a suíte foi interrompida com Ctrl+C e não terminou normalmente.

A hipótese mais provável foi substituição incompleta das chamadas de dependências, com possível tentativa de acesso ao pool real. Não houve confirmação de conexão ou escrita real no banco naquela execução. A correção foi aplicar um script Python que reescreveu o construtor e verificou o número esperado de chamadas antes de salvar: quatro `pool.query` e uma chamada de cada um dos sete serviços restantes (contagem válida naquele estágio, antes da refatoração transacional posterior). A saída confirmou todas as substituições.

Foi ainda acrescentada uma defesa aos testes: simular `query` e `connect` do pool real, registrar acessos indevidos e falhar ao final se houver tentativa de acesso. O objetivo é impedir que uma regressão de injeção execute consultas reais durante a suíte. Não é necessário iniciar um banco de teste para esses cenários.

### 35.3 Cobertura dos 12 novos testes

- WireGuard executa independentemente dos demais coletores, com `equipment_id` correto, sem atualização indevida do status geral.
- Nenhuma dependência é consultada quando nenhuma coleta está agendada.
- WireGuard ignora equipamento offline, sucesso antigo, timestamp futuro, timestamp inválido e ausência de configuração habilitada.
- Retorno `skipped` do coletor é registrado pelo motivo, sem log de métricas bem-sucedidas.
- Erro de coleta atualiza o agendamento no `finally` e registra código de erro.
- Links WAN não são coletados com status online desatualizado.
- Uma observação com exatamente 90 segundos de idade é aceita para intervalos de 30 segundos.
- Links WAN são coletados com observação recente.

Resultado após a correção: **169/169 testes aprovados, 0 falhas, 1145,668433 ms**.

## 36. Etapa 2 — Restringir a comunicação REST WireGuard

### 36.1 Problema anterior e mudança

O `wireguardCollector.js` já normalizava apenas os campos necessários, mas `src/services/routerosRestClient.js` solicitava todos os campos de `/interface/wireguard` e `/interface/wireguard/peers`. Dependendo das permissões e da versão RouterOS, propriedades sensíveis poderiam chegar à memória do processo antes da normalização.

Foi adicionada uma constante interna `WIREGUARD_PROPERTIES`, com listas congeladas (`Object.freeze`) por endpoint. O cliente passou a construir automaticamente as consultas GET com `?.proplist=...`, sem aceitar listas arbitrárias fornecidas por quem chama `request`.

| Endpoint REST | Propriedades solicitadas |
|---|---|
| `/rest/interface/wireguard` | `.id`, `name`, `comment`, `disabled`, `running`, `mtu`, `listen-port`, `public-key` |
| `/rest/interface/wireguard/peers` | `.id`, `interface`, `public-key`, `name`, `comment`, `disabled`, `allowed-address`, `endpoint-address`, `endpoint-port`, `current-endpoint-address`, `current-endpoint-port`, `persistent-keepalive`, `last-handshake`, `rx`, `tx` |

`private-key`, `preshared-key` e propriedades não listadas não são solicitadas. A lista de endpoints permitidos continua sendo verificada antes de construir o caminho HTTP; não é possível acrescentar manualmente query strings por meio de `request(endpoint)`.

Após decodificar JSON, as duas respostas WireGuard devem ser arrays de objetos não nulos e não arrays. Todas as chaves de cada objeto devem constar da lista autorizada. Caso contrário, o cliente rejeita a resposta com `INVALID_WIREGUARD_RESPONSE`, sem entregar o objeto ao coletor. Campos obrigatórios para identificar peers continuam sendo validados por `normalizePeer`.

A validação é deliberadamente estrita. Uma versão RouterOS que devolva campos extras pode causar rejeição da coleta. A filtragem reduz dados recebidos, mas não significa que um servidor malcomportado seja incapaz de transmitir segredos: a resposta ainda é recebida e analisada em memória antes da rejeição. Não registrar corpos HTTP, cabeçalhos Authorization ou credenciais.

Não foram modificados TLS (CA privada, `rejectUnauthorized: true`, TLS mínimo 1.2), autenticação Basic, rede permitida, timeout de 10 segundos, limite de resposta de 5 MiB, demais GETs ou método POST de ping. O método `ping` continua verificando destino e origem; a validação central de uma chamada direta a `request('/ping', body)` permanece pendente. Não foi concedida a policy `sensitive` ao usuário de monitoramento.

### 36.2 Testes automatizados e teste real

Criado `tests/monitoring/routerosRestClient.test.js`, com simulação de `https.request` e de eventos de resposta usando `EventEmitter`, credenciais fictícias e instância sem leitura de CA real. Sete cenários: lista exata de propriedades de peers, lista de interfaces, rejeição de propriedade sensível, rejeição de resposta não-array, bloqueio de endpoint manipulado, preservação do POST `/ping` e rejeição de corpo em GET WireGuard.

Resultado: **176/176 testes aprovados, 0 falhas, 1354,404324 ms**.

Em seguida foi feita consulta real de leitura na VPS, como usuário `mikrotik-api`, obtendo credenciais internamente por `getMonitoringCredentials('1')` e chamando `getWireGuardInterfaces()` e `getWireGuardPeers()`. Nenhum campo de credencial ou resposta bruta foi impresso.

```text
Interfaces WireGuard: 1
Peers WireGuard: 1
OK: Consultas WireGuard restritas e validadas.
```

Isso confirmou a compatibilidade da filtragem GET `.proplist` e da validação estrita com o RouterOS do laboratório. Não equivale a homologação de todas as versões/dispositivos.

## 37. Etapa 3 — Integridade temporal das observações

### 37.1 Regras compartilhadas

Criado `src/modules/monitoring/observationFreshness.js`, exportando `isFreshObservation(timestamp, nowMs, maxAgeMs)`. O utilitário aceita timestamps `Date` ou string interpretável como data, rejeita valores nulos, tipos inadequados, limites não finitos ou negativos e timestamps inválidos. Uma observação é fresca se `0 <= nowMs - observedMs <= maxAgeMs`, com ambos os limites inclusivos. Não se aceita timestamp futuro. A função não exige um formato ISO estrito para strings; os produtores internos utilizam ISO UTC ou `Date` do PostgreSQL.

Janelas empregadas:

| Informação | Limite | Padrão com intervalos atuais |
|---|---|---:|
| Estado geral do equipamento | `max(30000, min(resource_interval_seconds, interface_interval_seconds) * 3000)` ms | 90 s |
| Inventário de interfaces (tráfego e WG) | `interface_interval_seconds * 2000` ms | 60 s |
| Observação WAN para eventos | `max(30000, link_interval_seconds * 2000)` ms | 60 s |

O estado geral não prova que cada interface está atualizada; por isso há validações distintas. Os tempos refletem janelas de tolerância, não garantias de execução no instante exato.

### 37.2 Interface Collector

Em `collectors/interfaceCollector.js`, o timestamp `collectedAt` é capturado após receber `getInterfaces()` e antes de começar a persistência. O INSERT passa a fornecer `$12::TIMESTAMPTZ` para `first_seen_at` e `last_seen_at`. No conflito, `last_seen_at = EXCLUDED.last_seen_at`; `first_seen_at` não é alterado. O resumo devolve o mesmo `collectedAt`, em vez de gerar outro horário ao concluir a transação.

Isso separa o momento da leitura do momento da gravação. A proteção contra uma coleta avulsa concorrente que sobrescreva inventário com amostra mais antiga ainda não é completa; a exclusividade do processo normal foi implementada na etapa seguinte.

### 37.3 Descoberta, tráfego e eventos WAN

Em `linkDiscoveryService.js`, a resposta de `getInterfaces()` dentro de `Promise.all` passa a ser empacotada como `{ items, observedAt }` no instante de conclusão dessa requisição. O retorno da descoberta contém `interfaceObservedAt`. Endereços e rotas continuam sendo lidos em paralelo, sem garantia de snapshot atômico no RouterOS.

Em `collectors/linkCollector.js`, a consulta de tráfego inclui `resource_interval_seconds`. A coleta considera o inventário utilizável apenas se o equipamento estiver `online`, o `last_success_at` estiver na janela do status geral e o `last_seen_at` estiver na janela do inventário. A regra rejeita timestamps futuros, ao contrário da verificação anterior que só comparava a idade com o máximo. O cálculo de taxa ainda exige contador crescente e observações distintas, respeitando a lacuna máxima já existente.

O retorno dos links passa a transportar `interfaceObservedAt` (da descoberta REST) e `probeObservedAt` (da sondagem, se presente), além do `collectedAt` geral. São tempos distintos, e não devem ser confundidos com o horário de leitura da tela.

Em `monitoringScheduler.js`, `processLinkEvents` usa `interfaceObservedAt` para validar a idade e como `observedAt` enviado a `processLinkObservation`. Uma observação antiga, futura ou ausente se transforma em observação `unknown` com o horário do processamento. Assim, a máquina de estados existente pode descartar duplicatas ou observações fora de ordem usando o timestamp original, sem contar a mesma amostra duas vezes como uma nova falha.

Ainda não há uma máquina de estados com relógios independentes para a sondagem e o estado físico da interface. `probeObservedAt` está disponível para esse trabalho futuro. Como `pathVerified` permanece falso, eventos de qualidade/queda do provedor continuam bloqueados. Não habilitar atribuição de ISP antes da homologação do caminho de cada WAN.

### 37.4 WireGuard Collector

Em `collectors/wireguardCollector.js`, `collectWireGuard(equipmentId, dependencies)` passou a aceitar `database`, `getCredentials` e `createClient`, com os serviços reais como padrão. A consulta de configurações sob `FOR UPDATE` passou a retornar também `interface_interval_seconds`, e a consulta de interfaces `wg` presentes passou a retornar `last_seen_at`.

Antes de escrever qualquer peer, todos os peers recebidos são conferidos com o inventário. Se uma interface necessária não estiver presente ou não tiver leitura válida dentro de duas vezes o intervalo de interfaces (60 s por padrão), a transação é desfeita e retorna `skipped: true` com `interface_inventory_missing` ou `interface_inventory_stale`. Não atualizar alguns peers e deixar outros parcialmente atualizados no mesmo ciclo. O Scheduler registra o motivo.

As regras de taxas, contadores, persistência dos peers e retenção seguem as da Parte II. A decisão de ignorar o ciclo preserva o último estado conhecido, que não deve ser mostrado pelos futuros endpoints como atual sem verificar sua idade. A verificação é relativa ao horário de leitura dos peers, não uma leitura simultânea de interfaces e peers. Uma lista vazia de peers não entra nessa validação por peer; a segurança da marcação de ausências em cenários concorrentes ainda requer atenção.

### 37.5 Testes

Criado `tests/monitoring/observationFreshness.test.js`, com oito cenários: aceitação de observações recentes/no limite; rejeição de observações antigas/futuras/inválidas; preservação do timestamp WAN em chamadas repetidas; WAN antiga como desconhecida; WAN futura como desconhecida; rollback WG por inventário antigo; rollback WG por inventário futuro; gravação WG com inventário recente (três métricas de primeira amostra).

Resultado: **184/184 testes aprovados, 0 falhas, 1515,976367 ms**. Estes testes simulam relógio e dependências; a execução dos coletores após o reinício consolidado é uma validação separada.

## 38. Etapa 4 — Concorrência e consistência transacional

### 38.1 Lock exclusivo do Monitoring Engine

Criado `src/modules/monitoring/monitoringLockService.js`, exportando `MONITORING_LOCK_ID = 704006` e `acquireMonitoringLock(database = pool, onLost = () => {})`.

O serviço reserva uma conexão do pool e executa `SELECT pg_try_advisory_lock($1::BIGINT) AS acquired`. Se o lock não estiver disponível, descarta a sessão com `client.release(true)` e retorna `null`. Se estiver disponível, mantém a sessão reservada durante toda a execução e retorna um objeto com `release()` assíncrono e idempotente. Ao liberar normalmente, executa `pg_advisory_unlock`, verifica a confirmação e descarta a conexão; em caso de falha também descarta a sessão.

São instalados listeners `error` e `end` para detectar perda da sessão, chamando `onLost` apenas uma vez depois da aquisição. O pool do monitor tem máximo de dez conexões; uma fica reservada para exclusividade. O serviço de retenção mantém o lock distinto `704005`. A migration 007 usou esse último lock em sua operação de alteração de esquema, conforme Parte II.

`src/monitor.js` foi refatorado: carrega dotenv, cria Scheduler, adquire lock antes de iniciar ciclos, rejeita inicialização duplicada com `MONITOR_ALREADY_RUNNING`, registra `Lock exclusivo adquirido.` e trata `SIGINT`/`SIGTERM` com encerramento único. O encerramento espera a inicialização e o ciclo atual, libera a sessão exclusiva e encerra o pool. Perda inesperada detectada do lock chama `process.exit(1)`, permitindo reinício pelo systemd (`Restart=on-failure` já configurado). Não foi modificada a unidade systemd nesta sessão.

O advisory lock é de sessão, cooperativo, não uma barreira de escrita universal. Ele protege processos que usam o novo ponto de entrada e a mesma base PostgreSQL. Não impede chamadas avulsas aos coletores, não fornece fencing token e não garante detecção instantânea de uma conexão silenciosamente perdida. Evitar executar um segundo monitor manualmente em produção; testar exclusividade somente com aquisição do lock ou testes controlados.

### 38.2 Status e incidentes na mesma transação

Antes, `MonitoringScheduler.updateStatus` gravava em `monitoring_settings` e depois `processEquipmentEvents` iniciava uma transação independente. Uma falha no serviço de incidentes deixaria o status alterado sem atualizar a máquina de estados.

Em `equipmentEventService.js`, `processEquipmentObservation` passou a receber também `errorCode = null`. Depois do `BEGIN` e do lock `FOR UPDATE` da configuração habilitada, atualiza `status`, `last_check_at`, `last_success_at` (apenas se online) e `last_error` dentro da mesma transação dos estados e incidentes. Usa o timestamp `observedAt`, não `NOW()`. A condição `last_check_at IS NULL OR last_check_at < $4::TIMESTAMPTZ` impede que uma observação mais antiga ou igual sobrescreva o status atual. Se nenhuma linha for atualizada, retorna `skipped: true`, `reason: 'stale_observation'`, após rollback, sem processar os estados. Se o monitoramento estiver desabilitado, mantém o retorno antecipado da transação existente.

A transação abrange os quatro tipos de incidente de equipamento, estados pendentes e eventos abertos/resolvidos. Uma falha posterior desfaz também a atualização do status. Métricas coletadas anteriormente e eventos WAN ainda são operações separadas; não há atomicidade de todo o ciclo.

No Scheduler, foi removido `updateStatus`. `processEquipmentEvents(equipment, status, observedAt, errorCode)` chama o serviço injetado, retorna verdadeiro se não ignorado e falso em caso de erro/skip. `monitorEquipment` acompanha `statusPersisted`; coletas WAN e WG exigem `!failure && statusPersisted`, além do status `online` fresco. Isso evita utilizar um sucesso anterior para autorizar coleta secundária depois de falha na observação atual ou na sua gravação.

Ainda é preciso distinguir erros internos PostgreSQL/configuração de erros REST de equipamento, tratar alterações de configuração durante uma coleta, evitar reaproveitar estado pendente de uma configuração antiga e avaliar transações que falham durante rollback. O campo `updated_at` não serve sozinho como versão estável de configuração, pois também pode mudar com a atualização do status.

### 38.3 Testes e evidência

Criado `tests/monitoring/monitoringConsistency.test.js`, com nove testes:

- Aquisição e liberação idempotente de lock; segunda aquisição recusada; descarte de sessão após erro de aquisição; notificação única de perda; descarte quando liberação não confirmada.
- Status e quatro estados de incidente persistidos na mesma transação; rollback após falha no processamento de incidente; observação antiga ignorada; bloqueio WAN/WG quando a persistência falha.

Resultado: **193/193 testes aprovados, 0 falhas, 1618,516897 ms**. Teste PostgreSQL real foi realizado no encerramento (seção 40).

## 39. Etapa 5 — Endurecimento do Monitoring Repository

### 39.1 Problema e correção

O `saveSettings` de `src/modules/monitoring/monitoringRepository.js` utilizava `INSERT ... ON CONFLICT DO UPDATE`, com `COALESCE` para preservar a senha existente. Entretanto, quando `enabled = true` e não se informava senha nova, os valores do INSERT eram nulos. O PostgreSQL podia rejeitar a linha proposta pela restrição `monitoring_settings_enabled_credentials` antes de executar o ramo de atualização.

A migration 003 contém ainda `monitoring_settings_valid_encryption`, exigindo que os três campos estejam todos nulos ou sejam um conjunto válido (ciphertext não vazio, nonce de 12 bytes e tag de 16 bytes). Não foi modificada nenhuma restrição.

`saveSettings(equipmentId, data, { database = pool, encrypt = encryptPassword } = {})` agora valida que `data` é um objeto não nulo e não array. Mantém as validações anteriores de ID, booleano `enabled`, porta, usuário, senha e rede WireGuard `10.10.0.2–254`. A senha nova, quando informada, é criptografada pela dependência `encrypt` (AES-256-GCM real por padrão). O algoritmo e a chave de criptografia não mudaram.

Dentro da transação, após lock do equipamento e validação do host, seleciona `password_ciphertext`, `password_nonce` e `password_auth_tag` da configuração atual com `FOR UPDATE`. Escolhe o conjunto novo ou o conjunto atual completo; se não existir nenhum, os três valores ficam nulos. Não descriptografa a senha anterior para preservá-la. Se habilitado e sem ciphertext, rejeita. O INSERT e o UPDATE gravam o mesmo conjunto selecionado, sem `COALESCE` separado por coluna. A resposta inclui `has_password` booleano e não retorna o material criptográfico.

O `ON CONFLICT` continua reinicializando o status para `unknown` e os timestamps/erro para nulos. Não apaga métricas, interfaces, peers ou incidentes. Não existe ainda reconciliação completa de incidentes pendentes após mudança de configuração.

### 39.2 Contrato de configuração para futura API

| Operação | Resultado |
|---|---|
| Criar configuração habilitada | Exige senha válida |
| Criar configuração desabilitada | Senha opcional |
| Alterar configuração sem nova senha | Preserva ciphertext, nonce e tag |
| Alterar senha | Substitui conjunto criptográfico integralmente |
| Desabilitar/reabilitar com credencial | Preserva/reutiliza senha |
| Consultar configuração | Exibe `has_password`, nunca senha, nonce ou tag |

A função permanece com semântica de configuração completa: `enabled`, `restPort` e `username` usam os defaults existentes quando omitidos. Não tratá-la como PATCH genérico. O futuro formulário deve omitir a propriedade `password` para preservar a senha; enviar string vazia, null ou booleano é inválido. A API ainda precisa aplicar schema estrito, limites, autorização e audit logs antes de expor essa operação. Mudança de host e credenciais durante coleta ainda precisa de proteção de versão/consistência.

### 39.3 Testes

Criado `tests/monitoring/monitoringRepository.test.js`, com criptografia e banco simulados, proteção contra acesso ao pool real e dez testes: cadastro habilitado, cadastro desabilitado, preservação integral, reabilitação, desabilitação, rotação, rejeição de habilitação sem senha, dados/senhas inválidos, host fora da rede e rollback por falha na gravação.

Resultado final da suíte: **203/203 testes aprovados, 0 falhas, 0 cancelados, 0 skipped, 0 todo; 1804,429259 ms**. Os testes simulados não exercitam as restrições reais do PostgreSQL, razão pela qual foi realizada a validação seguinte.

## 40. Validação operacional consolidada

### 40.1 PostgreSQL real: preservação de credenciais

A validação foi executada pelo usuário `mikrotik-api`, no diretório da API, com dotenv e o pool reais. Foi reservada uma conexão, criadas tabelas temporárias `equipments` e `monitoring_settings` (esta última com `LIKE public.monitoring_settings INCLUDING ALL`), e definido `search_path TO pg_temp`.

Inseriu-se um equipamento fictício ID 42 na tabela temporária. O `saveSettings` recebeu um adaptador de banco que utilizava exclusivamente a conexão reservada. A primeira gravação habilitada utilizou senha fictícia; a segunda alterou a porta de 8443 para 9443, omitindo a senha. `assert.deepEqual` comparou ciphertext, nonce e tag antes/depois; também foram validados `rest_port = 9443` e `has_password = true`. A sessão foi descartada com `client.release(true)`, removendo as tabelas temporárias.

O teste confirmou o caso que violava o CHECK do INSERT anterior, com a criptografia e as restrições copiadas do PostgreSQL real. Não modificou o cadastro real. A cópia temporária não reproduz integralmente FKs, triggers e relações externas; não é um teste de todas as restrições de produção. A senha fictícia não foi impressa, nem a chave do ambiente.

### 40.2 PostgreSQL real: advisory lock

Ainda antes do reinício do monitor, foram feitas duas aquisições de `acquireMonitoringLock()` em conexões distintas. A primeira obteve o lock; a segunda retornou `null`. Depois de liberar a primeira, uma terceira aquisição foi bem-sucedida e liberada. Nenhuma segunda instância do Scheduler foi iniciada.

Saída confirmada pelo usuário:

```text
OK: Credencial preservada no PostgreSQL real.
OK: Segunda instância bloqueada pelo PostgreSQL.
OK: Lock liberado e reutilizado.
OK: Validação concluída.
```

A segunda mensagem refere-se à tentativa de aquisição do lock, não à execução real de dois processos `monitor.js`. O teste foi feito antes do reinício justamente porque o processo antigo ainda não utilizava o lock. Não repetir esse teste esperando adquirir o lock enquanto o monitor atualizado estiver ativo.

### 40.3 Reinício e estado dos serviços

Após os 203 testes e as validações reais, foi executado:

```bash
sudo systemctl restart mikrotik-monitor.service
sudo systemctl is-active \
    mikrotik-api.service \
    mikrotik-monitor.service \
    mikrotik-retention.timer
sudo journalctl -u mikrotik-monitor.service -n 25 --no-pager
```

Resultado do `is-active`: três linhas `active`. Apenas o monitor foi reiniciado. Não foram reiniciados Fastify, Nginx ou PostgreSQL, nem interrompido o timer de retenção.

Às 01:03:41 UTC de 07/12/2026 (22:03:41 de 06/12 em Brasília), o processo anterior PID 118242 foi encerrado normalmente e o systemd registrou `Started mikrotik-monitor.service`. Antes do reinício, esse processo registrava 10 métricas de recursos, oito interfaces descobertas (quatro running), uma WAN com duas métricas de tráfego e quatro de sondagem, e um peer WireGuard ativo com cinco métricas. CPU e RAM observadas eram do roteador, não da VPS. As coletas anteriores não comprovam a execução do código novo.

**Limite da evidência:** o trecho do journal termina na mensagem de inicialização do systemd. Ainda não contém `Lock exclusivo adquirido` nem coletas do novo PID. `active` não garante que a inicialização assíncrona e o primeiro ciclo terminaram. O timer ativo tampouco comprova que o último lote de retenção foi bem-sucedido.

Conferência final, somente de leitura, quando o monitor já tiver realizado seus primeiros ciclos:

```bash
pid=$(systemctl show -p MainPID --value mikrotik-monitor.service)
echo "PID atual do monitor: $pid"
if [ "$pid" -gt 0 ]; then
    sudo journalctl -u mikrotik-monitor.service \
        "_PID=$pid" -n 40 --no-pager
else
    sudo systemctl status mikrotik-monitor.service --no-pager
fi
```

Esperar logs de aquisição do lock e coletas de recursos, interfaces, links e WireGuard pertencentes ao PID atual, sem erros recorrentes. O primeiro cálculo de tráfego WAN pode não produzir taxas porque o cache em memória é reinicializado; o WireGuard usa contadores anteriores persistidos e pode produzir três ou cinco métricas conforme a validade das amostras. Não interpretar coleta ignorada, status desconhecido ou ausência de métrica como taxa zero.

## 41. Inventário das alterações e publicação

Arquivos modificados nesta sessão (inventário baseado nas instruções aplicadas e resultados informados; confirmar lista com `git status`):

| Arquivo | Operação |
|---|---|
| `src/modules/monitoring/monitoringScheduler.js` | Injeção de dependências, validade temporal e consistência |
| `src/services/routerosRestClient.js` | Listas de propriedades e validação WireGuard |
| `src/modules/monitoring/observationFreshness.js` | Novo utilitário temporal |
| `src/modules/monitoring/collectors/interfaceCollector.js` | Timestamp de leitura REST |
| `src/modules/monitoring/collectors/linkCollector.js` | Validade de estado/inventário e timestamps |
| `src/modules/monitoring/linkDiscoveryService.js` | Timestamp da leitura das interfaces |
| `src/modules/monitoring/collectors/wireguardCollector.js` | Injeção de dependências e inventário fresco |
| `src/modules/monitoring/monitoringLockService.js` | Novo serviço de lock exclusivo |
| `src/monitor.js` | Inicialização e encerramento protegidos |
| `src/modules/monitoring/equipmentEventService.js` | Status e incidentes atômicos |
| `src/modules/monitoring/monitoringRepository.js` | Preservação de credenciais |
| `tests/monitoring/monitoringScheduler.test.js` | 12 novos testes |
| `tests/monitoring/routerosRestClient.test.js` | 7 novos testes |
| `tests/monitoring/observationFreshness.test.js` | 8 novos testes |
| `tests/monitoring/monitoringConsistency.test.js` | 9 novos testes |
| `tests/monitoring/monitoringRepository.test.js` | 10 novos testes |
| `readme.md` | Parte III, documentação do endurecimento |

Não houve migration 008 nem mudança planejada em dependências, configurações RouterOS ou unidades systemd. Não publicar dados reais, arquivo `.env`, chaves privadas ou dumps. O `.gitignore` foi ampliado no commit anterior para material PKI e backups. A proteção do Git não substitui inspeção dos arquivos preparados, especialmente se já rastreados.

Commit proposto, separado da implementação inicial dos coletores e dos endpoints futuros:

```text
fix(monitoring): endurece segurança e consistência do motor de monitoramento

Adiciona 46 testes de regressão e injeta dependências para isolar a suíte.
Restringe propriedades REST WireGuard e valida respostas permitidas.
Preserva timestamps de observação e bloqueia inventário desatualizado.
Protege o monitor com advisory lock e grava status e incidentes atomicamente.
Preserva credenciais criptografadas quando a senha não é informada.
Documenta validações reais e pendências antes dos endpoints REST.
```

Antes de publicar, conferir logs do PID atual, branch `main`, `origin`, `git status`, arquivos preparados e `git diff --cached --check`. Preparar somente os arquivos da sessão, incluindo `readme.md`, e publicar com `git push origin main`, sem force. O commit não altera o processo em execução e não exige outro reinício. Em caso de divergência remota, revisar antes de integrar. O hash do commit desta sessão não é conhecido no momento da redação.

## 42. Roadmap atualizado e ponto de retomada

Esta seção atualiza o checklist histórico da seção 31. As Partes I e II permanecem como registro dos marcos anteriores.

- [x] Base do aplicativo desktop, autenticação, CRUD centralizado e WinBox.
- [x] API HTTPS e PostgreSQL; sete migrations existentes.
- [x] Engine, coletores, incidentes, retenção e histórico WireGuard inicial.
- [x] Regressão do Scheduler e proteção contra acesso real nos novos testes.
- [x] Restrição REST WireGuard validada no MikroTik residencial.
- [x] Validade temporal e preservação de timestamp WAN nos cenários testados.
- [x] Advisory lock implementado e validado com duas sessões PostgreSQL.
- [x] Status/incidentes de equipamento na mesma transação (testes simulados).
- [x] Preservação de credencial com senha omitida (testes simulados e PostgreSQL real temporário).
- [ ] Conferir logs do monitor atualizado após reinício e confirmar publicação deste marco.
- [ ] Implementar endpoints REST de leitura autenticados.
- [ ] Implementar configuração de monitoramento/classificação com auditoria, validação e controle de concorrência.
- [ ] Interface Monitoramento Electron/React; depois Dashboard geral.
- [ ] Incidentes WireGuard e Telegram.
- [ ] Homologação multi-WAN e SLA; backup/restauração e auditoria de infraestrutura.

### 42.1 Próximo marco — endpoints REST de monitoramento

Rotas propostas (ainda não implementadas nesta sessão; o contrato final será definido ao desenvolver):

| Método e rota | Finalidade |
|---|---|
| `GET /monitoring/overview` | Visão geral de equipamentos |
| `GET /monitoring/equipments/:id` | Estado atual do equipamento |
| `GET /monitoring/equipments/:id/interfaces` | Inventário de interfaces |
| `GET /monitoring/equipments/:id/links` | Estado e métricas WAN |
| `GET /monitoring/equipments/:id/wireguard` | Inventário e atividade de peers |
| `GET /monitoring/equipments/:id/metrics` | Série temporal para gráficos |
| `GET /monitoring/events` | Incidentes abertos e histórico |
| `GET /monitoring/equipments/:id/settings` | Configuração pública de monitoramento |
| `PUT /monitoring/equipments/:id/settings` | Atualização auditada de configuração |
| `PATCH /monitoring/interfaces/:id` | Classificação e alertas |

Ordem proposta: iniciar com leituras autenticadas e contratos pequenos, validar schemas e respostas com Fastify, avançar para métricas e eventos; por último, habilitar escritas auditadas. Consultar `src/app.js`, rotas existentes de equipamentos/autenticação, migrations e código de monitoramento do commit atualizado antes de escrever os módulos novos.

Os GETs devem consultar o PostgreSQL, nunca iniciar coleta síncrona no MikroTik. Devem respeitar autenticação JWT/sessão vigente e o modelo de autorização do projeto. Não expor senha, ciphertext, nonce, tag, Authorization, corpo REST bruto ou campos sensíveis desnecessários. Usar SQL parametrizado, schemas explícitos, validação de IDs BIGINT (preservar strings para não perder precisão JavaScript), filtros, paginação, limites de intervalo/quantidade e ordenação estável.

Estado atual deve distinguir desabilitado, desconhecido, desatualizado e inacessível; devolver timestamp real e indicador de atualidade. Histórico deve preservar unidades e lacunas; usar médias ponderadas por contagem de amostras nos rollups, evitar dupla contagem ao combinar resoluções e não preencher ausência com zero. Contadores acumulados não são volume transferido. Handshake recente não equivale a teste de conectividade ponta a ponta. `pathVerified=false` continua bloqueando atribuição de falha ao ISP.

### 42.2 Pendências técnicas que não foram resolvidas neste ciclo

- Versão/consistência de configuração durante coletas; mudanças de host, senha, usuário, classificação ou ativação não devem permitir gravar uma leitura obtida sob configuração anterior. Avaliar antes de disponibilizar endpoints de escrita.
- Audit logs de alterações de monitoramento, schemas estritos, semântica PUT/PATCH, validação e limites de campos; não expor o repository interno diretamente.
- Fencing/concorrência além do advisory lock cooperativo; chamadas avulsas, perda silenciosa de sessão, observações fora de ordem e inventário vazio de peers. Avaliar rollback e descarte seguro de conexões quando houver falhas de transação.
- Verificar idade das observações também no momento da consulta, separar tempos de interface e sondagem para eventos de qualidade e não tratar intervalos sem dados como disponibilidade comprovada.
- Distinguir erro PostgreSQL/configuração de erro de comunicação RouterOS. A classificação genérica `api_error` ainda pode representar erro interno.
- Validar parâmetros de `/ping` centralmente, restringir outras propriedades REST se necessário e auditar logs/segredos e privilégios. Confirmar limpeza de PKCS12 temporários, isolamento da VPN, firewall e renovação da CA/certificados.
- Semântica de handshake nunca realizado/zero, eventos WireGuard (idle não equivale a falha), reset de contadores e precisão de métricas históricas; notificações Telegram.
- Homologação multi-WAN com ambiente autorizado: sondagens efetivamente isoladas por provedor, falhas e recuperações reais, failover e qualidade; metodologia SLA com lacunas explícitas. Não alterar o roteamento nem desconectar cabos no laboratório residencial para antecipar essa homologação.
- Retenção: confirmar execução efetiva dos lotes, capacidade, backlog, autovacuum e recuperação; implementar backup seguro do PostgreSQL, CA, configurações e segredos. O Git não é backup do banco.
- Confirmar validade/renovação atual do certificado HTTPS público; as datas anteriores são históricas.

## 43. Fontes e limites da Parte III

A atualização usa como base o README de 1047 linhas publicado na branch `main`, cujo blob Git é `f6ee68cba9595fc88315c476973557cd05ef1768`. A cópia local de referência foi conferida pelo hash do conteúdo. Foram consultados no GitHub os módulos relevantes do commit base, as migrations e testes existentes, e utilizados os scripts de alteração e saídas de terminal desta sessão. As Partes I e II foram preservadas como histórico; o cabeçalho foi atualizado e a Parte III registra o estado mais recente.

As alterações locais desta sessão ainda não puderam ser inspecionadas diretamente no GitHub. Os resultados de teste e de implantação são os relatados pelo usuário; não houve execução independente da suíte ou acesso SSH pelo assistente. A validação real do primeiro ciclo do processo novo e o hash do commit desta sessão permanecem pendentes. Nenhum segredo foi adicionado ao documento.
---

# Parte IV — Implementação e validação da API REST de monitoramento (06/12/2026)

## 44. Contexto e marco de partida

A sessão de desenvolvimento de endpoints ocorreu na noite de 06/12/2026 (UTC−3); os registros UTC da VPS já indicam 07/12/2026. Esta parte atualiza as pendências e propostas das seções 31 e 42, mantendo as partes anteriores como registro histórico.

O marco anterior foi publicado na branch `main` do repositório `gabrielconstantinogh-eng/mikrotik-manager-api` no commit `097aac0d7cef652574ff92a24780fe86c2adf5e4`, às 22:17:09 de 06/12/2026 (Brasília), com a mensagem `fix(monitoring): endurece segurança e consistência do motor de monitoramento`. O commit foi consultado no GitHub. O novo PID 137402 apresentou coletas reais dos quatro coletores após o reinício anterior, com intervalos aproximados de 34 s para recursos/interfaces/links e 67 s para WireGuard. A validação operacional pendente da Parte III foi, portanto, concluída no laboratório.

Durante a inspeção do commit, identificou-se que `equipmentRoutes.js` havia sido deslocado para `src/modules/monitoring/equipments/`, enquanto `src/app.js` ainda apontava para `src/modules/equipments/equipmentRoutes.js`. A correção proposta e aplicada consistiu em restaurar o caminho original com `git mv` e ajustar a importação de `equipmentService` para `../../services/equipmentService`. A importação e a inicialização posterior da API foram bem-sucedidas. Não houve alteração planejada do contrato do CRUD de equipamentos.

Objetivo desta sessão: disponibilizar os dez endpoints planejados, com leitura do PostgreSQL, autenticação e gestão de sessões já existentes, validação, limites, gravações auditadas e proteção concorrente das configurações. Não foram criadas migrations adicionais nem alterados os intervalos de coleta, roteamento do MikroTik ou unidades systemd.

## 45. Arquitetura e inventário de módulos

O fluxo de leitura é Desktop (Electron Main/preload) → HTTPS/Nginx → Fastify → serviço → repository → PostgreSQL. O Monitoring Engine permanece autônomo e independente das requisições do Desktop. Nenhum GET de monitoramento inicia uma coleta RouterOS. O renderer ainda não foi integrado aos novos endpoints.

| Módulo | Responsabilidade |
|---|---|
| `src/app.js` | Registrar `monitoringRoutes` depois das rotas existentes, reutilizando `app.authenticate` |
| `src/modules/equipments/equipmentRoutes.js` | Caminho original restaurado |
| `src/modules/monitoring/monitoringRoutes.js` | Dez rotas, validação de parâmetros e tratamento de erros |
| `monitoringReadRepository.js` | Overview, equipamento, interfaces, WAN e WireGuard |
| `monitoringReadService.js` | Paginação, projeção e validade temporal de estados/métricas |
| `monitoringHistoryRepository.js` | Consulta histórica parametrizada, escopos e agregação |
| `monitoringHistoryService.js` | Validação de métrica, resolução, período e normalização de pontos |
| `monitoringEventReadRepository.js` | Consulta de incidentes, filtros, resumo e detalhes permitidos |
| `monitoringEventReadService.js` | Filtros, duração, paginação e contrato de incidentes |
| `monitoringConfigGuard.js` | Chave de lock por equipamento e registro de auditoria |
| `monitoringConfigService.js` | Leitura pública de configuração, PUT e PATCH estritos |
| `monitoringRepository.js` | Gravação de configurações com auditoria/lock quando chamado com ator; listagem habilitada filtrável por ID |
| `monitoringLockService.js` | Generalização do identificador do advisory lock |
| `monitoringScheduler.js` | Lock individual por ciclo, releitura de configuração e liberação em finally |

Os nomes sem prefixo na tabela pertencem a `src/modules/monitoring/`. Os cinco novos arquivos de teste são `monitoringRoutes.test.js`, `monitoringNetworkRoutes.test.js`, `monitoringHistory.test.js`, `monitoringEventRead.test.js` e `monitoringConfig.test.js`, sob `tests/monitoring/`.

A implementação usa CommonJS, `node:test`, `node:assert/strict` e `Fastify.inject`. Os repositories utilizam SQL parametrizado; nomes dinâmicos de escopo/resolução são controlados por listas permitidas. As novas suítes HTTP usam autenticação simulada e dependências injetadas, protegendo contra acesso involuntário ao pool real nos harnesses. A validação HTTPS separada utiliza autenticação e sessões reais.

## 46. Contrato REST comum

Base HTTPS: `https://162.35.42.197`. Usar `Authorization: Bearer <accessToken>` obtido em `POST /auth/login`; renovações e logout seguem o contrato de autenticação existente. O `app.authenticate` verifica JWT e sessão vigente no PostgreSQL, incluindo usuário ativo. Todas as dez rotas de monitoramento são protegidas pelo hook `onRequest` do plugin. O modelo de acesso é compartilhado entre usuários autenticados da empresa; não há segregação por cliente/tenant nem RBAC novo neste marco.

| Método | Caminho | Finalidade |
|---|---|---|
| GET | `/monitoring/overview` | Resumo e equipamentos paginados |
| GET | `/monitoring/equipments/:id` | Estado atual e últimas métricas de recursos |
| GET | `/monitoring/equipments/:id/interfaces` | Inventário de interfaces |
| GET | `/monitoring/equipments/:id/links` | WAN, taxas e última sondagem válida |
| GET | `/monitoring/equipments/:id/wireguard` | Peers, handshake, contadores e taxas |
| GET | `/monitoring/equipments/:id/metrics` | Uma série histórica por consulta |
| GET | `/monitoring/events` | Incidentes e resumo filtrado |
| GET | `/monitoring/equipments/:id/settings` | Configuração pública |
| PUT | `/monitoring/equipments/:id/settings` | Atualização auditada da configuração |
| PATCH | `/monitoring/interfaces/:id` | Classificação/alertas auditados |

IDs de equipamento, interface e peer são strings decimais positivas, com valor máximo `9223372036854775807` (BIGINT PostgreSQL). Não converter IDs e contadores acumulados de 64 bits para `Number` indiscriminadamente. Contadores retornam como strings decimais ou `null`. Datas são UTC ISO 8601; o Desktop poderá exibir em horário local. Representações UTC com `Z` ou `+00:00` são equivalentes nas respostas. Parâmetros temporais de entrada das consultas históricas exigem `Z` (com segundos e milissegundos opcionais de três dígitos).

Paginação dos endpoints que listam itens: `limit` padrão 50, mínimo 1, máximo 100; `offset` padrão 0, máximo 10000. Overview e eventos retornam total de todos os registros filtrados; interfaces, WAN e peers utilizam `limit + 1` para determinar `has_more` sem total. Ordenação por ID numérico, exceto eventos (início e ID decrescentes). Paginação por offset não é um snapshot estável entre requisições se o inventário mudar.

| HTTP | Significado |
|---|---|
| 200 | Consulta ou atualização bem-sucedida; série/lista vazia também é válida |
| 400 | ID, filtro, período ou corpo inválido, ou configuração sem credencial necessária |
| 401 | Token ausente/inválido ou sessão revogada/expirada |
| 404 | Equipamento/escopo/interface inexistente nas rotas de detalhe/configuração/histórico |
| 409 | Alteração concorrente com coleta ou outra configuração (tentar posteriormente) |
| 413 | Corpo de escrita acima do limite de 4096 bytes |
| 415 | Tipo de conteúdo não suportado |
| 500 | Falha interna; mensagem genérica sem detalhes SQL |

Não há endpoint de devolução de senha de monitoramento. Não incluir senha, ciphertext, nonce, auth tag, chaves privadas ou pré-compartilhadas em respostas ou logs. As rotas de configuração retornam apenas `has_password` como indicador de credencial. O endpoint WG também omite a chave pública. Metadados de rede e nomes de usuários REST são informações internas e permanecem protegidos por autenticação. O endpoint de credenciais do CRUD antigo para WinBox tem finalidade distinta e não deve ser confundido com monitoramento.

## 47. Overview, detalhe e inventário

### 47.1 Overview

`GET /monitoring/overview?limit=50&offset=0` retorna `as_of`, `summary`, `pagination` e `items`. O resumo contém `total`, `online`, `offline`, `auth_error`, `tls_error`, `api_error`, `unknown`, `disabled` e `not_configured`, inclusive contagens zero. O LEFT JOIN com `monitoring_settings` inclui equipamentos ainda não configurados. Cada item inclui `equipment_id`, `name`, `host`, `description`, `favorite`, `configured`, `enabled`, `reported_status`, `status`, `last_check_at`, `last_success_at`, quatro intervalos de coleta e `as_of`.

`reported_status` é o último estado persistido; `status` é o estado efetivo calculado na consulta. Equipamentos sem configuração são `not_configured`; desabilitados são `disabled`; observações ausentes, futuras ou antigas são `unknown`. Para estados monitorados, a idade máxima do último check é `max(30, min(resource_interval_seconds, interface_interval_seconds) * 3)` segundos; `online` exige também último sucesso válido nessa janela. Um status antigo de falha não deve ser exibido como indisponibilidade atual comprovada.

### 47.2 Detalhe de equipamento

`GET /monitoring/equipments/1` retorna os campos do overview e `resources`, com as últimas amostras de `cpu_load`, `memory_total`, `memory_free`, `memory_used`, `memory_usage`, `disk_total`, `disk_free`, `disk_used`, `disk_usage`, `uptime`. Cada amostra tem `metric_type`, `value`, `unit`, `collected_at`, `fresh`. Valor atual exige equipamento online, valor finito e idade de até três intervalos de recursos. Quando inválido, `value: null`, `fresh: false`, timestamp preservado. Não inventar valores para métricas ausentes.

### 47.3 Interfaces

`GET /monitoring/equipments/1/interfaces` retorna `equipment_id`, `equipment_status`, `as_of`, `pagination`, `items`. Item: `interface_id`, `name`, `comment`, `type`, `classification`, `alerts_enabled`, `operational_status`, `fresh`, `last_known` (`running`, `disabled`, `present`), `rx_bytes`, `tx_bytes`, `rx_errors`, `tx_errors`, `first_seen_at`, `last_seen_at`.

Estado efetivo: `up`, `down`, `disabled`, `missing`, `unknown`. Dados atuais exigem equipamento online e inventário de até dois intervalos de interface; se ausente ou desatualizado, contadores não são apresentados como atuais. `last_known` distingue o último estado persistido do atual. Interfaces removidas continuam no inventário histórico conforme comportamento do coletor. As consultas de detalhe e inventário usam leituras separadas, portanto não garantem snapshot transacional único.

## 48. Links WAN e WireGuard

### 48.1 WAN

`GET /monitoring/equipments/1/links` usa a estrutura paginada de interfaces, restringindo a `wan_primary` e `wan_secondary`. Adiciona:

```json
{
  "path_verified": false,
  "internet_status": "unknown",
  "traffic": {
    "download": {"value": 6671.13, "unit": "bps", "collected_at": "2026-12-07T01:56:02.109Z", "fresh": true},
    "upload": {"value": 7532.62, "unit": "bps", "collected_at": "2026-12-07T01:56:02.109Z", "fresh": true}
  },
  "probe": {
    "diagnostic_status": "online",
    "collected_at": "2026-12-07T01:56:04.636Z",
    "fresh": true,
    "latency_avg_ms": 5.169,
    "packet_loss_percent": 0,
    "packets_sent": 6,
    "packets_received": 6
  }
}
```

Exemplo parcial baseado na validação real (timestamps normalizados para Z). As taxas WAN correspondem às métricas `rx_rate`/`tx_rate` sem `peer_id` e precisam ter o timestamp da última leitura de contadores. A idade máxima das taxas é dois intervalos de interface. Sondagem exige interface operacional recente, idade de até dois intervalos de link, seis pacotes enviados, contagem recebida coerente com a perda (tolerância 0,01 ponto percentual) e métricas pertencentes à mesma observação. Perda total não reutiliza latência anterior; latência nula é válida nesse caso. `diagnostic_status` representa o resultado da última sondagem válida, não a disponibilidade comprovada do provedor. Tentativas inválidas não são todas persistidas, então uma sondagem recente pode não ser a última tentativa. Manter `path_verified=false`/`internet_status=unknown` até homologação multi-WAN. Não produzir SLA de ISP a partir deste diagnóstico.

### 48.2 WireGuard

`GET /monitoring/equipments/1/wireguard` retorna peers paginados. Campos: `peer_id`, `interface_id`, `interface_name`, `name`, `comment`, `allowed_addresses`, `endpoint_address`, `endpoint_port`, `current_endpoint_address`, `current_endpoint_port`, `persistent_keepalive_seconds`, `status`, `fresh`, `disabled`, `alerts_enabled`, `last_known`, `last_handshake_at`, `handshake_age_seconds`, `rx_bytes`, `tx_bytes`, `traffic`, `first_seen_at`, `last_seen_at`.

`last_known` contém estado persistido, presença do peer/interface e timestamp do handshake. Validade atual depende de equipamento online, peer/interface presentes, idade do peer de até dois intervalos WG e idade da interface de até dois intervalos de interface. Estado administrativo desabilitado prevalece quando a observação é recente. `active`, `stale`, `never_connected`, `disabled` e `unknown` são estados do último inventário, não testes ponta a ponta. Idade do handshake é string em segundos referente à coleta; não representa cronômetro atualizado a cada requisição. Taxas `wireguard_rx_rate` e `wireguard_tx_rate` precisam corresponder à última observação do peer e são nulas quando inválidas/desabilitadas. RX/TX representam a perspectiva do roteador/peer monitorado, não necessariamente direção do tráfego percebida pelo usuário final.

A validação real de 06/12 mostrou peer 1 (`peer1`, `wg-ubuntu`) ativo, handshake de 71 s, RX 49305600 bytes, TX 136734368 bytes, taxas 2879,29 e 6533,51 bps; ambas recentes. Nenhuma desconexão física foi provocada.

## 49. Séries temporais e retenção

`GET /monitoring/equipments/:id/metrics` aceita `metric`, `from`, `to` obrigatórios; `resolution` opcional (padrão `raw`); `interface_id` e `peer_id` conforme escopo. Uma consulta retorna uma série. Período semiaberto `[from,to)`, sem fim futuro, início anterior ao fim; datas UTC canônicas. Para agregados, ambos os limites devem estar alinhados à resolução UTC. Limite absoluto de 10000 pontos; se excedido, rejeitar em vez de truncar silenciosamente.

| Resolução | Janela de retenção nominal | Período máximo por requisição |
|---|---|---|
| raw (0) | 7 dias | 24 horas |
| 5m (300) | 90 dias | 7 dias |
| 1h (3600) | 365 dias | 365 dias |

Cortes reutilizam `calculateCutoffs` do serviço de retenção: bruto alinhado a 300 s, demais a 3600 s. As janelas não garantem existência de dados durante todo o período; respeitar datas de instalação, lacunas e backlog de retenção. Para o filtro de um ano, alinhar a janela ao corte efetivo, não assumir que qualquer intervalo móvel de 365 dias é aceito.

| Escopo | Métricas permitidas e unidade |
|---|---|
| Equipamento (sem interface/peer) | `cpu_load`, `memory_usage`, `disk_usage` (percent); `memory_total`, `memory_free`, `memory_used`, `disk_total`, `disk_free`, `disk_used` (bytes); `uptime` (seconds) |
| Interface (interface obrigatória, sem peer) | `rx_rate`, `tx_rate` (bps); `probe_latency_avg` (ms); `probe_packet_loss` (percent); `probe_packets_sent`, `probe_packets_received` (packets) |
| Peer (interface e peer obrigatórios) | `wireguard_rx_bytes`, `wireguard_tx_bytes` (bytes); `wireguard_rx_rate`, `wireguard_tx_rate` (bps); `wireguard_handshake_age` (seconds) |

O repository verifica existência e associação equipamento/interface/peer na mesma consulta. Resolução raw lê somente `monitoring_metrics`; 5m agrega amostras brutas e rollups de 300 s; 1h agrega brutas e rollups de 300/3600 s usando `UNION ALL` e `date_bin` UTC. Transferências da retenção são atômicas, removendo registros de origem e somando rollups na mesma transação, de modo que a consulta SQL única não duplique as mesmas observações durante transferência normal. A média é `SUM(value_sum)/SUM(sample_count)`, nunca média não ponderada de médias. Mínimo/máximo e timestamps extremos são preservados. Uma janela sem dados retorna `points: []`, `point_count: 0`; não preencher com zero.

Exemplos de caminhos (percent-encoding de datas pelo cliente):

```text
/monitoring/equipments/1/metrics?metric=cpu_load&resolution=5m&from=2026-12-07T01:00:00Z&to=2026-12-07T02:00:00Z
/monitoring/equipments/1/metrics?metric=rx_rate&interface_id=1&resolution=5m&from=2026-12-07T01:00:00Z&to=2026-12-07T02:00:00Z
/monitoring/equipments/1/metrics?metric=wireguard_rx_rate&interface_id=8&peer_id=1&resolution=5m&from=2026-12-07T01:00:00Z&to=2026-12-07T02:00:00Z
```

Resposta inclui `equipment_id`, `interface_id`, `peer_id`, `metric`, `unit`, `scope`, `resolution`, `resolution_seconds`, `from`, `to`, `point_count`, `points`. Exemplo real da hora 22h–23h Brasília em 06/12 (um ponto horário):

```json
{
  "timestamp": "2026-12-07T01:00:00.000Z",
  "value": 5.05607476635514,
  "min": 3,
  "max": 18,
  "sum": 541,
  "sample_count": 107,
  "first_sample_at": "2026-12-07T01:00:22.114Z",
  "last_sample_at": "2026-12-07T01:59:57.539Z"
}
```

Dados agregados: `value` é média por amostra, não média ponderada pelo tempo; para latência é média das sondagens (não ponderada por pacotes recebidos). Perda é média de porcentagens das sondagens; não afirmar SLA. `sum` de contadores acumulados/uptime não equivale a volume ou tempo total. Contadores históricos em DOUBLE PRECISION podem perder precisão para inteiros muito grandes. Os gráficos devem preservar lacunas e usar `min`/`max` quando pertinente. Histórico não é invalidado só por o equipamento estar offline agora.

Validação PostgreSQL real: 107 pontos brutos, 12 de 5 min, 1 horário; média 541/107 = 5,056074766%. Consolidação isolada: amostra bruta 30, rollup de 5 min com soma 30/2 amostras, rollup horário com soma 50/2 amostras; resultado 5 amostras, soma 110, média 22, mínimo 10, máximo 30. Sem alteração de dados permanentes. HTTPS real confirmou os três escopos, incluindo 12 pontos WAN e 12 pontos WG.

## 50. Histórico de incidentes

`GET /monitoring/events` aceita filtros opcionais `equipment_id`, `interface_id` (exige equipamento), `status` (`all` padrão, `open`, `resolved`), `severity` (`info`, `warning`, `critical`), `event_type`, `from` e `to` (ambos juntos, intervalo máximo de 365 dias), `limit`, `offset`.

Tipos permitidos: `equipment_unreachable`, `equipment_auth_error`, `equipment_tls_error`, `equipment_api_error`, `link_interface_down`, `link_internet_down`, `link_packet_loss`, `link_high_latency`. Não foram adicionados eventos de peers WG. Eventos de qualidade/Internet WAN continuam condicionados a `pathVerified=true` no serviço de incidentes.

A consulta retorna incidentes que se sobrepõem ao intervalo: `started_at < to` e `resolved_at IS NULL OR resolved_at > from`. O estado aberto/resolvido refere-se à situação atual, não à situação em `to`. Resumo (`total`, `open`, `resolved`, `critical_open`) inclui todos os registros que atendem a todos os filtros, inclusive filtro de estado/severidade. Ausência de correspondência retorna 200 com lista vazia; não implica que equipamento/ interface solicitados existam.

Campos de item: `event_id`, `equipment_id`, `interface_id`, `equipment_name`, `interface_name`, `event_type`, `severity`, `message`, `started_at`, `resolved_at`, `created_at`, `details`, `status`, `duration_seconds`. `details` é projetado por lista permitida de propriedades de abertura/recuperação, incluindo `observedStatus`, `interfaceName`, `classification`, `operationalStatus`, `internetStatus`, `pathVerified`, `packetLoss`, `latencyAvg`, `confirmedAt`, `confirmationThreshold`, `recoveryConfirmedAt`, `recoveryThreshold`, `source`. Omissão de campos não previstos é verificada; isso não é sanitização recursiva de valores arbitrários futuros.

Duração de incidente resolvido = resolução menos início; aberto = `as_of` menos início, em segundos inteiros. Não é duração recortada ao filtro nem prova de indisponibilidade física contínua. Nomes atuais são obtidos por JOIN; `details.interfaceName` pode preservar nome de abertura. Não fechar incidentes artificialmente ao perder observabilidade ou desabilitar monitoramento.

Validação real: 1 incidente resolvido e 0 em aberto; tipo não informado. Teste isolado: 2 incidentes sobrepostos ao período (1 aberto crítico e 1 resolvido), duração do resolvido 600 s, paginação de 1 item com `has_more=true`, filtros de interface/estado e exclusão de campo não autorizado confirmados. Um terceiro incidente anterior ao período ficou de fora.

## 51. Configurações e auditoria

### 51.1 GET de configuração

`GET /monitoring/equipments/:id/settings` retorna `equipment_id`, `configured`, `enabled`, `rest_port`, `username`, os quatro intervalos, `has_password`, `updated_at`. Para equipamento existente sem configuração, retorna `configured=false`, `enabled=false`, porta 8443, usuário `mkmanager-monitor`, intervalos 30/30/30/60 s, `has_password=false`, `updated_at=null`. Inexistente retorna 404. Estado operacional é consultado no endpoint de detalhe, não neste contrato de configuração.

### 51.2 PUT de configuração

`PUT /monitoring/equipments/:id/settings`, JSON, exige os três campos `enabled` (boolean), `restPort` (inteiro 1..65535), `username` (texto não vazio, até 150 caracteres, sem dois-pontos; trim aplicado). `password` opcional, texto não vazio de até 256 caracteres, sem conversão automática de tipo. Omitir a propriedade para preservar a credencial; string vazia e null são inválidos. Primeiro cadastro habilitado exige credencial; desabilitado pode não ter senha. Gravação não testa credencial imediatamente no RouterOS. O repository restringe o host à rede 10.10.0.2–254. Os intervalos não são editáveis nesta versão. Corpo limitado a 4096 bytes; campos não autorizados rejeitados pelo service. Resposta pública equivalente à leitura de configuração, sem componentes criptográficos.

```json
{
  "enabled": true,
  "restPort": 8443,
  "username": "mkmanager-monitor"
}
```

Exemplo sem nova senha; não aplicar em produção sem intenção de alterar. A gravação utiliza os três componentes AES-256-GCM juntos, preservando-os quando não há nova senha. A atualização redefine status para unknown e limpa último check/sucesso/erro. Quando chamada com ator, limpa confirmações pendentes da máquina de estados e registra auditoria na mesma transação. Não resolve incidentes abertos automaticamente. Não há endpoint de remoção explícita de credencial.

### 51.3 PATCH de interface

`PATCH /monitoring/interfaces/:id` aceita um ou ambos os campos `classification` e `alerts_enabled` (boolean estrito). Classificações: `unclassified`, `wan_primary`, `wan_secondary`, `lan`, `vlan`, `wireguard`, `other`. Corpo vazio ou campos extras inválidos. Campos omitidos permanecem inalterados. A interface é identificada por ID global; inexistente retorna 404.

```json
{"classification":"wan_primary","alerts_enabled":true}
```

Resposta: `interface_id`, `equipment_id`, `name`, `classification`, `alerts_enabled`, `updated_at`. Mudanças limpam confirmações pendentes do escopo; estado confirmado e incidentes existentes são mantidos. Alertas do motor ainda estão limitados às regras implementadas (WAN); configurar alertas em LAN/WG não cria automaticamente novos tipos de incidente. Não há restrição de uma única WAN principal nesta versão.

### 51.4 Auditoria e exclusão mútua

Ações `monitoring.settings.update` (entidade equipment, ID do equipamento) e `monitoring.interface.update` (entidade monitoring_interface, ID da interface). Ator vem de `request.user.sub`, IP de `request.ip` conforme configuração atual de proxy; não assumir que seja o IP original externo, pois `trustProxy=false`. Detalhes de settings incluem `enabled`, `rest_port`, `credential_changed` (boolean), não a senha; detalhes de interface incluem `equipment_id` e valores antes/depois. Falha de auditoria desfaz a atualização (rollback).

O lock global do monitor continua em 704006 e o de retenção em 704005. A chave individual de equipamento é o negativo de seu ID BIGINT positivo. `monitorEquipmentWithLock` usa `acquireMonitoringLock` generalizado, obtém sessão dedicada, recarrega configuração habilitada pelo ID, executa o ciclo e libera em finally. Se status unknown e last_check_at null, reinicia o agendamento daquele equipamento. Lock indisponível faz o Scheduler pular o ciclo. Perda detectada da conexão do lock encerra o processo do monitor. Na API, `pg_try_advisory_xact_lock` tenta a mesma chave dentro da transação; conflito retorna 409, sem aguardar indefinidamente. A ordem de bloqueio de linhas mantém settings antes de interface quando aplicável. O lock serializa as rotas novas com ciclos normais do Scheduler, não todas as operações possíveis no banco.

Validação real isolada: configuração inicial, preservação byte a byte dos componentes criptográficos, atualização parcial de interface, conflito com segunda conexão, quatro registros de auditoria sem credenciais e rollback provocado por restrição temporária em audit_logs. Nenhum cadastro real foi alterado. Ainda não houve teste de gravação válida pelo HTTPS real: deliberadamente evitado para preservar o laboratório; as rotas de escrita foram testadas via HTTP simulado e os serviços de escrita via PostgreSQL real temporário.

## 52. Implantação, testes e evidências

| Marco | Testes aprovados | Novos testes |
|---|---:|---:|
| Motor inicial | 157 | — |
| Endurecimento | 203 | 46 |
| Overview/detalhe/interfaces | 212 | 9 |
| WAN/WireGuard | 224 | 12 |
| Séries temporais | 235 | 11 |
| Incidentes | 244 | 9 |
| Configurações/concorrência | 254 | 10 |

Total do marco de endpoints: +51 testes. Total da sessão de 06/12: +97 testes (+61,8% em quantidade, não medida de cobertura de código). Última execução: 254 testes, 254 aprovados, 0 falhas/cancelados/ignorados/todo, 4986,402755 ms. A suíte não equivale a teste de carga nem homologação multi-WAN.

Primeiro reinício da API (22:35:43 Brasília): systemd informou active após 47 ms e Nginx retornou 502. Às 22:36:10 `/health` retornou 200 e PostgreSQL conectado. Causa provável: requisição antes de Fastify iniciar a escuta; não foi medida a latência exata de prontidão. Para o primeiro lote, os três GETs retornaram 401 sem autenticação, 200 autenticados, paginação e IDs inválidos retornaram 400, logout 200 e token revogado 401. Recursos 10/10 recentes, 8 interfaces (4 up), CPU 5%, memória 63,73%, disco 80,88% no instante do teste.

Durante o registro das últimas rotas, um script de substituição retornou `Estrutura inesperada. Arquivo preservado.`. A causa exata não foi estabelecida. Os 254 testes passaram e a conferência posterior por `app.hasRoute` confirmou explicitamente as dez rotas. Não foi necessário reaplicar o script.

Implantação final em ordem: registrar/verificar rotas localmente com Fastify; reiniciar `mikrotik-monitor.service`, aguardar confirmação de lock exclusivo; reiniciar `mikrotik-api.service`, aguardar `/health` 200. O health retornou `{"status":"online","database":"connected","serverTime":"2026-12-07T02:37:58.522Z"}` (23:37:58 Brasília). API, monitor e timer de retenção retornaram active. Isso confirma prontidão do processo e acesso ao PostgreSQL; não comprova execução de novos lotes de retenção nem todos os ciclos do Scheduler após esse reinício.

Validação HTTPS consolidada (TLS verificado normalmente, sem `-k`):

- 10/10 rotas retornaram 401 sem autenticação, inclusive PUT e PATCH.
- Login real retornou 200; oito GETs retornaram 200.
- Verificação recursiva das chaves de resposta não encontrou os campos proibidos testados de senha/criptografia/WG privada ou pré-compartilhada.
- CPU: raw 107 pontos, 5m 12 pontos, 1h 1 ponto.
- WAN interface 1 e WG interface 8/peer 1: 12 pontos em 5m cada.
- Configuração: configured=true, enabled=true, has_password=true.
- PUT inválido, PATCH inválido, limit=101 e severity inválida retornaram 400.
- Logout 200, token revogado rejeitado com 401.

Os scripts de validação usaram senha digitada com getpass, token somente em memória e encerramento de sessão em finally; não incluíram credenciais nas saídas compartilhadas. A validação de gravações legítimas foi feita com tabelas temporárias, encerrando a conexão ao final. O acesso direto do Desktop aos novos endpoints ainda não foi implementado/testado.

### 52.1 Procedimento operacional para futuras alterações

```bash
cd /opt/mikrotik-manager/api
set -o pipefail
node --check src/app.js && npm test | tail -n 15
```

Quando houver alterações apenas na API, reiniciar somente a API após testes aprovados. Quando mudanças envolvem o protocolo de lock compartilhado, carregar primeiro o monitor e confirmar inicialização, depois a API. Para consultar readiness após reiniciar a API, fazer tentativas limitadas em vez de interpretar um 502 imediatamente como falha permanente:

```bash
for i in $(seq 1 20); do
    if curl -fsS --max-time 3 https://162.35.42.197/health; then
        echo
        break
    fi
    sleep 1
done
systemctl is-active mikrotik-api.service mikrotik-monitor.service mikrotik-retention.timer
```

Se não responder, investigar journal e status, sem desabilitar TLS. O loop acima é diagnóstico manual; automações de implantação devem falhar explicitamente se esgotarem as tentativas. Não executar reinício só por fazer commit/push.

## 53. Versionamento e marco de encerramento

O marco de endpoints está pronto para versionamento com os limites de validação explicitados. Consultar `git status`, branch `main`, diff e arquivos preparados. A restauração do caminho de equipmentRoutes já pode estar staged pelo git mv. Preparar os arquivos de código/testes da sessão e este README; não usar `git add -A` indiscriminadamente nem publicar segredos/dados/PKI/dumps. Conferir `git diff --cached --check` e a lista dos arquivos. Mensagem proposta:

```text
feat(monitoring): implementa endpoints REST de monitoramento

Implementa dez rotas autenticadas de inventário, estado atual, WAN, WireGuard, histórico, incidentes e configuração.
Valida filtros, paginação, escopos BIGINT e atualidade das observações.
Consolida séries temporais brutas e rollups com média ponderada por amostras.
Adiciona atualização auditada de configurações e classificação de interfaces sem exposição de credenciais.
Protege ciclos do Scheduler e alterações de configuração com advisory locks por equipamento.
Restaura o caminho das rotas de equipamentos e adiciona 51 testes automatizados.
Documenta validações PostgreSQL e HTTPS, total de 254 testes aprovados e roadmap do Desktop.
```

Publicar com `git push origin main`, sem force. Hash novo ainda não conhecido; confirmar publicação consultando o GitHub na próxima sessão. O README deve permanecer com o nome `readme.md` no repositório. Esta atualização não requer reiniciar os serviços.

## 54. Roadmap atualizado e integração Desktop

- [x] Base desktop, CRUD centralizado, login, WinBox e conexões locais.
- [x] API centralizada, HTTPS, PostgreSQL e migrations 001–007.
- [x] Motor de coleta, eventos de equipamentos/WAN, retenção e WireGuard.
- [x] Primeiro marco de endurecimento publicado (`097aac0`).
- [x] Dez endpoints REST implementados; 8 GETs validados via HTTPS, 2 escritas validadas nos cenários descritos.
- [x] Auditoria transacional de configuração e classificação; lock cooperativo por equipamento.
- [ ] Publicar o marco de endpoints e confirmar hash no GitHub.
- [ ] Integrar cliente de monitoramento no Main Process do Electron, IPC e preload com operações explícitas e validação.
- [ ] Desenvolver a página Monitoramento (primeiro inventário e estado atual, depois detalhe com recursos, WAN/WG, histórico e incidentes, configuração).
- [ ] Dashboard geral após a página de monitoramento; alertas/notificações Telegram e eventos WG.
- [ ] Homologação multi-WAN, metodologia de SLA, escalabilidade, backup/restauração e segurança operacional.

Na próxima sessão, consultar os dois repositórios antes de editar: API `gabrielconstantinogh-eng/mikrotik-manager-api`, branch main, e Desktop `gabrielconstantinogh-eng/mikrotik-manager`, verificando branch e HEAD efetivos. Preservar a interface escura, Poppins, sidebar fixa e componentização já adotadas. Reutilizar cliente HTTPS e gerenciamento de tokens existentes no Main Process; não enviar tokens ou senhas ao renderer, não expor IPC arbitrário que aceite qualquer URL/SQL. Os formulários devem omitir `password` quando vazia, nunca preencher com senha existente; manter os nomes de campos do contrato (GET `rest_port`, PUT `restPort`). Tratar 409 como conflito transitório com nova tentativa controlada; não repetir escritas infinitamente. Diferenciar offline de desconhecido/desabilitado/não configurado e valor zero de `null`. IDs e contadores acumulados devem permanecer strings. Apresentar sondagem como diagnóstico sem afirmar disponibilidade do ISP. Exibir timestamp/validade de dados e lacunas nos gráficos. Os exemplos conceituais de telas nas conversas não são interface implementada.

## 55. Limitações e pendências técnicas atualizadas

- Concorrência: locks individuais protegem somente operações cooperativas (ciclos normais do Scheduler e novas rotas de configuração). O CRUD antigo de host/equipamento e chamadas avulsas aos coletores/saveSettings sem ator não participam necessariamente do lock. Não há fencing contra perda silenciosa da sessão; avaliar também cache de taxas WAN e amostras de configuração anterior ao editar credenciais/host. Limpar confirmação pendente não invalida todo inventário ou histórico antigo. A leitura de configuração não tem revisão/ETag; alterações concorrentes podem sobrescrever formulários antigos. Não afirmar consistência universal.
- Pool: máximo existente 10; lock global e até 3 locks de equipamento ocupam conexões dedicadas durante ciclos normais, além das consultas e retenção. Avaliar latência, filas, starvation, limites de CPU/RAM, timeout SQL e carga concorrente. Sem teste de grande escala. Consultas de histórico anual podem agregar muitos dados; índices/planos devem ser avaliados. Distinção de erros PostgreSQL versus RouterOS continua pendente.
- Validação: escrita válida via HTTPS no ambiente real não executada; testes em tabelas temporárias não reproduzem todos os triggers/FKs da produção (LIKE INCLUDING ALL não copia todas essas estruturas). Testar ambiente de homologação autorizado, incluindo 409 real via HTTP e falhas/recuperações, quando disponível. Script de registro com falha anterior confirmado por inspeção de rotas, mas causa não identificada.
- API: proteção autenticada compartilhada, sem autorização por tenant. Avaliar rate limits de leitura, schemas de resposta/projeção explícita adicionais, rejeição de parâmetros extras (configuração padrão AJV pode removê-los em vez de rejeitar), proteção de logs e limites de consultas. As rotas de escrita de configuração validam tipos no service. O resumo de eventos é condicionado a todos os filtros. O campo `updated_at` de settings muda também com o monitor; não tratá-lo como data exclusiva de mudança administrativa.
- Semântica temporal: estados atuais dependem de frescor; não extrapolar diagnóstico antigo. Snapshot único não garantido entre leituras separadas. Peer ativo não garante alcance ponta a ponta; semântica do handshake zero/nunca conectado continua a confirmar. Sondagens inválidas não são todas armazenadas, e taxas podem retornar null enquanto novas amostras são calculadas. Eventos abertos podem permanecer após desativação/reclassificação; não inferir recuperação. Definir política explícita de supressão/encerramento administrativo no futuro.
- Histórico/SLA: ausência de amostras não é zero nem disponibilidade comprovada. Média de latência por sondagem, não por pacote; contadores acumulados não devem ser somados como volume. Para SLA, tratar lacunas, períodos não observados, sobreposição de incidentes e caminho efetivamente verificado. Não realizar alterações de roteamento/cabos no laboratório residencial para antecipar homologação multi-WAN.
- Infraestrutura: confirmar execução real da retenção, backlog, autovacuum e capacidade de disco; testar backup/restauração PostgreSQL e CA, renovar certificados, revisar isolamento de peers e firewall, limpeza de arquivos PKI temporários, permissões RouterOS e validação central de ping. Git não é backup do banco. O 502 transitório observado no primeiro restart pode ser tratado futuramente com readiness explícita.

## 56. Fontes e limites da Parte IV

Base: README publicado no commit `097aac0d7cef652574ff92a24780fe86c2adf5e4`, blob `6932230f9de515268f8f4565b8027e351cad0ba2`, conferido por hash Git da cópia local. Consultados no GitHub `src/app.js`, rotas de autenticação/equipamentos, migrations 001/003/004/005/006/007, repositories, coletores, serviços de eventos, retenção, frescor, lock e Scheduler relevantes. A implementação dos novos módulos locais foi reconstruída a partir do código fornecido durante a conversa e das saídas de validação enviadas pelo usuário; ainda não houve inspeção direta da versão nova no GitHub nem execução independente pelo assistente. Partes I–III preservadas como histórico (cabeçalho atualizado). Os resultados reais são os reportados, e exemplos JSON são contratos ou trechos de respostas devidamente identificados, não chamadas adicionais. Nenhuma senha, token, chave privada ou dump foi acrescentado.

---

# Parte V — Refatoração da arquitetura modular

## 57. Objetivo da refatoração

Após a implementação e validação dos dez endpoints
REST de monitoramento, o backend foi reorganizado
para melhorar sua legibilidade, manutenção e
capacidade de evolução.

Commit de referência anterior:

`5521815c66d1b10c3876a96c1f15952ca9b59724`

A reorganização preserva o modelo de monólito
modular, a linguagem JavaScript, o CommonJS,
o Fastify e o PostgreSQL.

Não foram introduzidas novas dependências,
migrations ou regras de negócio.

## 58. Nova estrutura de diretórios

```text
api/
├── migrations/
├── scripts/
├── src/
│   ├── app.js
│   ├── monitor.js
│   ├── retention.js
│   ├── config/
│   │   └── database.js
│   ├── integrations/
│   │   └── routeros/
│   │       └── routerosRestClient.js
│   ├── shared/
│   │   └── security/
│   │       ├── credentialEncryptionService.js
│   │       └── passwordService.js
│   └── modules/
│       ├── auth/
│       ├── equipments/
│       └── monitoring/
│           ├── collectors/
│           ├── configuration/
│           ├── engine/
│           ├── events/
│           ├── history/
│           ├── network/
│           ├── read/
│           ├── retention/
│           ├── routes/
│           └── utils/
├── tests/
│   ├── integrations/
│   │   └── routeros/
│   └── monitoring/
│       ├── collectors/
│       ├── configuration/
│       ├── engine/
│       ├── events/
│       ├── history/
│       ├── network/
│       ├── retention/
│       ├── routes/
│       └── utils/
├── package.json
├── package-lock.json
└── readme.md
```

## 59. Responsabilidades arquiteturais

| Diretório | Responsabilidade |
|---|---|
| config | Configuração da infraestrutura |
| integrations/routeros | Comunicação HTTPS com RouterOS |
| shared/security | Criptografia de credenciais e senhas |
| modules/auth | Autenticação e sessões |
| modules/equipments | Cadastro e gerenciamento de equipamentos |
| monitoring/collectors | Coleta e persistência de observações |
| monitoring/configuration | Configuração, credenciais e auditoria |
| monitoring/engine | Scheduler e exclusão mútua |
| monitoring/events | Incidentes e máquina de estados |
| monitoring/history | Consultas de séries temporais |
| monitoring/network | Descoberta e sondagem WAN |
| monitoring/read | Consultas de estado atual |
| monitoring/retention | Consolidação e retenção histórica |
| monitoring/routes | Exposição das rotas REST |
| monitoring/utils | Funções auxiliares |

Os testes acompanham a organização funcional
dos módulos correspondentes.

Os pontos de entrada permanecem em src/app.js,
src/monitor.js e src/retention.js, preservando
as unidades systemd e os comandos de execução.

## 60. Inventário dos arquivos reorganizados

| Caminho anterior | Caminho atual |
|---|---|
| `src/services/routerosRestClient.js` | `src/integrations/routeros/routerosRestClient.js` |
| `src/services/equipmentService.js` | `src/modules/equipments/equipmentService.js` |
| `src/modules/monitoring/monitoringConfigGuard.js` | `src/modules/monitoring/configuration/monitoringConfigGuard.js` |
| `src/modules/monitoring/monitoringConfigService.js` | `src/modules/monitoring/configuration/monitoringConfigService.js` |
| `src/modules/monitoring/monitoringRepository.js` | `src/modules/monitoring/configuration/monitoringRepository.js` |
| `src/modules/monitoring/monitoringLockService.js` | `src/modules/monitoring/engine/monitoringLockService.js` |
| `src/modules/monitoring/monitoringScheduler.js` | `src/modules/monitoring/engine/monitoringScheduler.js` |
| `src/modules/monitoring/equipmentEventService.js` | `src/modules/monitoring/events/equipmentEventService.js` |
| `src/modules/monitoring/eventStateMachine.js` | `src/modules/monitoring/events/eventStateMachine.js` |
| `src/modules/monitoring/linkEventService.js` | `src/modules/monitoring/events/linkEventService.js` |
| `src/modules/monitoring/monitoringEventReadRepository.js` | `src/modules/monitoring/events/monitoringEventReadRepository.js` |
| `src/modules/monitoring/monitoringEventReadService.js` | `src/modules/monitoring/events/monitoringEventReadService.js` |
| `src/modules/monitoring/monitoringHistoryRepository.js` | `src/modules/monitoring/history/monitoringHistoryRepository.js` |
| `src/modules/monitoring/monitoringHistoryService.js` | `src/modules/monitoring/history/monitoringHistoryService.js` |
| `src/modules/monitoring/linkDiscoveryService.js` | `src/modules/monitoring/network/linkDiscoveryService.js` |
| `src/modules/monitoring/linkProbeService.js` | `src/modules/monitoring/network/linkProbeService.js` |
| `src/modules/monitoring/monitoringReadRepository.js` | `src/modules/monitoring/read/monitoringReadRepository.js` |
| `src/modules/monitoring/monitoringReadService.js` | `src/modules/monitoring/read/monitoringReadService.js` |
| `src/modules/monitoring/metricRetentionService.js` | `src/modules/monitoring/retention/metricRetentionService.js` |
| `src/modules/monitoring/monitoringRoutes.js` | `src/modules/monitoring/routes/monitoringRoutes.js` |
| `src/modules/monitoring/observationFreshness.js` | `src/modules/monitoring/utils/observationFreshness.js` |
| `src/services/credentialEncryptionService.js` | `src/shared/security/credentialEncryptionService.js` |
| `src/services/passwordService.js` | `src/shared/security/passwordService.js` |
| `tests/monitoring/routerosRestClient.test.js` | `tests/integrations/routeros/routerosRestClient.test.js` |
| `tests/monitoring/wireguardCollector.test.js` | `tests/monitoring/collectors/wireguardCollector.test.js` |
| `tests/monitoring/monitoringConfig.test.js` | `tests/monitoring/configuration/monitoringConfig.test.js` |
| `tests/monitoring/monitoringRepository.test.js` | `tests/monitoring/configuration/monitoringRepository.test.js` |
| `tests/monitoring/monitoringConsistency.test.js` | `tests/monitoring/engine/monitoringConsistency.test.js` |
| `tests/monitoring/monitoringScheduler.test.js` | `tests/monitoring/engine/monitoringScheduler.test.js` |
| `tests/monitoring/equipmentEventService.test.js` | `tests/monitoring/events/equipmentEventService.test.js` |
| `tests/monitoring/eventStateMachine.test.js` | `tests/monitoring/events/eventStateMachine.test.js` |
| `tests/monitoring/linkEventService.test.js` | `tests/monitoring/events/linkEventService.test.js` |
| `tests/monitoring/monitoringEventRead.test.js` | `tests/monitoring/events/monitoringEventRead.test.js` |
| `tests/monitoring/monitoringHistory.test.js` | `tests/monitoring/history/monitoringHistory.test.js` |
| `tests/monitoring/linkProbeService.test.js` | `tests/monitoring/network/linkProbeService.test.js` |
| `tests/monitoring/metricRetentionService.test.js` | `tests/monitoring/retention/metricRetentionService.test.js` |
| `tests/monitoring/monitoringNetworkRoutes.test.js` | `tests/monitoring/routes/monitoringNetworkRoutes.test.js` |
| `tests/monitoring/monitoringRoutes.test.js` | `tests/monitoring/routes/monitoringRoutes.test.js` |
| `tests/monitoring/observationFreshness.test.js` | `tests/monitoring/utils/observationFreshness.test.js` |


Os exemplos históricos das partes anteriores
devem utilizar os caminhos atualizados desta tabela.

## 61. Procedimento de reorganização

A reorganização foi automatizada utilizando Python
e git mv, com validação antecipada dos destinos
e resolução dos imports relativos CommonJS.

Resultados da execução:

- 52 arquivos JavaScript examinados.
- 39 arquivos movimentados.
- 43 arquivos com imports atualizados.
- 92 imports relativos recalculados.
- 2 diretórios antigos vazios removidos.
- Nenhuma alteração planejada nas regras de negócio.
- Nenhuma migration ou dependência nova.

O script interrompe a execução caso identifique
imports não resolvidos, destinos conflitantes,
alterações locais anteriores ou caminhos dinâmicos
não suportados.

## 62. Validação de regressão

A validação realizada após a reorganização apresentou:

| Indicador | Antes | Depois |
|---|---:|---:|
| Diretórios | 14 | 36 |
| Arquivos | 62 | 62 |
| Testes aprovados | 254 | 254 |
| Testes com falha | 0 | 0 |
| Migrations | 7 | 7 |

Todos os arquivos JavaScript foram submetidos
ao node --check.

A suíte completa foi executada duas vezes,
com 254 testes aprovados em ambas as execuções.

O Fastify confirmou o registro de 19 rotas:

- 3 rotas de autenticação.
- 6 rotas de gerenciamento de equipamentos.
- 10 rotas de monitoramento.

A rota /health permanece no ponto de entrada
da API e não faz parte dessas 19 rotas.

O git diff HEAD --check foi concluído sem erros.

## 63. Diretrizes para evolução da arquitetura

1. Manter módulos organizados por domínio e função.
2. Manter SQL nos repositories ou serviços de
   persistência responsáveis pela operação.
3. Não concentrar regras de negócio nos handlers HTTP.
4. Isolar integrações externas em integrations/.
5. Colocar funcionalidades efetivamente compartilhadas
   em shared/, evitando uma pasta genérica de serviços.
6. Manter testes próximos da organização conceitual
   dos módulos que validam.
7. Separar refatorações estruturais de mudanças
   comportamentais no histórico Git.
8. Não criar abstrações ou microserviços sem uma
   necessidade concreta do projeto.

Uma futura integração Telegram poderá utilizar:

- src/modules/notifications/
- src/integrations/telegram/

Esses módulos ainda não foram implementados.

## 64. Encerramento e próximo marco

A refatoração estrutural passou nos testes de
regressão e no registro isolado das rotas.

O procedimento de implantação prevê reiniciar
o monitor e a API, verificar as coletas,
o endpoint /health, a proteção HTTP 401 e
o estado do timer de retenção.

A confirmação do timer ativo não comprova,
isoladamente, a execução bem-sucedida de
um novo lote de retenção.

Permanecem as limitações funcionais e operacionais
documentadas na seção 55.

O próximo marco será integrar os dez endpoints
REST de monitoramento ao aplicativo Desktop,
utilizando Electron, IPC, preload e React.

Não houve execução independente dos testes
ou acesso SSH pelo assistente. Os resultados
registrados foram fornecidos pelo desenvolvedor.

---

# Parte VI — Minha VPS: monitoramento da infraestrutura do servidor (07/12/2026)

> Implementação assistida pelo Codex, revisão do código, homologação na VPS Ubuntu e integração à branch principal. Esta parte registra a situação do backend em 07/12/2026 (UTC−3).

## 65. Contexto e objetivo

O MikroTik Manager já dispõe de um motor de monitoramento autônomo para os equipamentos RouterOS, com coleta periódica, persistência de métricas, incidentes e retenção histórica. A feature **Minha VPS** complementa essa arquitetura permitindo acompanhar a infraestrutura que sustenta o próprio sistema: recursos do servidor Ubuntu, tamanho do banco de dados, tráfego de rede e estado dos serviços essenciais.

O objetivo é disponibilizar uma visão operacional da VPS no aplicativo Desktop, sem exigir que o operador abra uma sessão SSH para consultar os indicadores básicos.

O escopo desta etapa é exclusivamente o backend. A página Minha VPS no Electron/React, seus gráficos e o gerenciamento do ciclo de atualização ainda não foram implementados.

## 66. Arquitetura e organização dos arquivos

A funcionalidade foi implementada como um domínio independente, preservando a organização modular da Parte V.

```text
src/
├── app.js
└── modules/
    └── vps/
        ├── vpsRoutes.js
        └── vpsStatus.js

tests/
└── vps/
    ├── vpsRoutes.test.js
    └── vpsStatus.test.js
```

| Arquivo | Responsabilidade |
|---|---|
| `src/app.js` | Registra o plugin de rotas da VPS e injeta o pool PostgreSQL existente. |
| `src/modules/vps/vpsRoutes.js` | Autenticação, autorização por ID de usuário, rate limit, cache e compartilhamento de coletas concorrentes. |
| `src/modules/vps/vpsStatus.js` | Coleta e normaliza os indicadores do Linux, PostgreSQL e systemd. |
| `tests/vps/vpsRoutes.test.js` | Testa o comportamento HTTP, as permissões e o controle de coletas. |
| `tests/vps/vpsStatus.test.js` | Testa o coletor com fontes de dados simuladas. |

Fluxo da requisição:

```text
Electron (integração futura)
        |
        | HTTPS + Bearer access token
        v
Nginx -> Fastify -> GET /vps/status
        |
        | JWT + sessão ativa + ID autorizado + rate limit
        v
vpsRoutes.js
        |
        | cache em memória / coleta compartilhada
        v
vpsStatus.js
        |
        +-- node:os             (CPU, load average, uptime, RAM total)
        +-- /proc/meminfo       (memória disponível)
        +-- statfs('/')         (capacidade e ocupação do filesystem)
        +-- /proc/net/dev       (contadores das interfaces)
        +-- PostgreSQL          (tamanho do banco)
        +-- systemctl show      (estado dos serviços)
```

Não foi criado um processo systemd adicional. A coleta ocorre no processo da API, sob demanda, utilizando módulos nativos do Node.js, o Fastify e o pool PostgreSQL já existente.

Não houve novas dependências NPM, migrations, tabelas ou alterações no motor de monitoramento RouterOS. A feature não grava séries temporais da VPS no PostgreSQL e não depende do Scheduler nem da rotina de retenção para funcionar.

## 67. Configuração e segurança

### 67.1 Variáveis de ambiente

As variáveis devem ser configuradas no ambiente do serviço da API (na implantação atual, no arquivo `/opt/mikrotik-manager/api/.env`).

```dotenv
# Monitoramento da própria VPS
VPS_STATUS_USER_IDS=1
VPS_WIREGUARD_INTERFACE=wg0
```

| Variável | Finalidade |
|---|---|
| `VPS_STATUS_USER_IDS` | Lista de IDs de contas autorizadas, separados por vírgula. Exemplo: `1,2`. Se ausente ou vazia, nenhuma conta tem acesso. |
| `VPS_WIREGUARD_INTERFACE` | Nome da interface gerenciada por wg-quick. Exemplo: `wg0`. |

O ID deve corresponder a uma conta real retornada pelo endpoint `POST /auth/login`, no campo `user.id`. Não se trata do UID do Linux nem de um novo papel administrativo no banco. O código utiliza uma lista explícita de IDs, independente do acesso normal às rotas de equipamentos.

Para identificar a interface WireGuard:

```bash
sudo wg show interfaces
```

Na homologação, foi identificada a interface `wg0` e autorizado o usuário de ID 1. Em outras instalações, esses valores devem ser adaptados.

O nome da interface é validado pelo padrão `^[a-zA-Z0-9_-]{1,15}$`. Se estiver ausente ou não for válido, a unidade WireGuard não é consultada e seu estado será `unconfigured`.

As configurações são lidas durante o registro das rotas; após alterá-las, reiniciar somente a API. Manter o arquivo .env protegido e fora do Git.

### 67.2 Autenticação e autorização

A rota reutiliza o mecanismo `app.authenticate` da API:

- Verifica o JWT e exige uma sessão válida no PostgreSQL, não revogada, não expirada e associada a um usuário ativo.
- Confere o identificador `sub` do token contra a lista de usuários autorizados.
- Verifica a autorização antes de entregar inclusive uma resposta já presente no cache.
- Configura o rate limit para 30 requisições por minuto por conta, usando o ID autenticado e o IP como fallback.
- Define `Cache-Control: no-store` no handler, para evitar armazenamento de respostas por clientes e caches HTTP intermediários.
- Não oferece operações de escrita, reinicialização de serviços, execução de comandos fornecidos pelo cliente ou alteração da configuração da VPS.

As unidades systemd consultadas são predefinidas no código, com a exceção do nome validado da interface WireGuard. A execução utiliza `execFile` com argumentos separados, sem shell, timeout de 1.500 ms por consulta e limite de saída de 8 KiB.

A API continua sendo executada pela conta de serviço existente, sem necessidade de ampliar permissões para root. As informações de infraestrutura são restritas aos usuários explicitamente autorizados.

## 68. Contrato REST

### 68.1 Endpoint

| Propriedade | Valor |
|---|---|
| Método | GET |
| Caminho | `/vps/status` |
| Autenticação | `Authorization: Bearer <accessToken>` |
| Autorização | ID presente em `VPS_STATUS_USER_IDS` |
| Parâmetros | Nenhum necessário |
| Limite | 30 requisições por minuto por conta |
| Atualização sugerida | 5 segundos |
| Persistência histórica | Não implementada para a VPS |

| Código HTTP | Significado |
|---|---|
| 200 | Consulta autorizada; pode conter indicadores indisponíveis. |
| 401 | Token ausente, inválido ou sessão inválida/expirada/revogada. |
| 403 | Conta autenticada, mas não autorizada para esta funcionalidade. |
| 429 | Limite de requisições excedido. |
| 5xx | Falha interna não tratada ou indisponibilidade da infraestrutura HTTP. |

### 68.2 Estrutura da resposta

Exemplo ilustrativo de resposta HTTP 200, com valores reduzidos para documentar o formato, não para representar uma coleta atual:

```json
{
  "sampledAt": "2026-12-07T19:59:59.592Z",
  "uptimeSeconds": 3600,
  "cpu": {
    "logicalCores": 1,
    "usagePercent": 20.5,
    "loadAverage": [0.15, 0.09, 0.05]
  },
  "memory": {
    "totalBytes": 2147483648,
    "availableBytes": 1610612736,
    "usedBytes": 536870912
  },
  "disk": {
    "totalBytes": 40000000000,
    "usedBytes": 7000000000,
    "availableBytes": 31000000000
  },
  "network": [
    {
      "name": "eth0",
      "receivedBytes": "100000000",
      "transmittedBytes": "50000000"
    },
    {
      "name": "wg0",
      "receivedBytes": "20000000",
      "transmittedBytes": "10000000"
    }
  ],
  "database": {
    "sizeBytes": "32000000"
  },
  "services": {
    "wireguard": { "state": "active", "subState": "exited" },
    "api": { "state": "active", "subState": "running" },
    "monitoring": { "state": "active", "subState": "running" },
    "retention": { "state": "active", "subState": "waiting" },
    "postgresql": { "state": "active", "subState": "exited" },
    "nginx": { "state": "active", "subState": "running" }
  }
}
```

### 68.3 Indicadores e origem dos dados

| Campo | Origem e interpretação |
|---|---|
| `sampledAt` | Timestamp ISO 8601 em UTC, atribuído ao concluir a coleta. |
| `uptimeSeconds` | Tempo de atividade do sistema operacional desde o boot, em segundos inteiros; não é o uptime do processo Node.js. |
| `cpu.logicalCores` | Quantidade de CPUs lógicas retornadas por `os.cpus()`. |
| `cpu.usagePercent` | Uso agregado da CPU, calculado pela diferença dos contadores entre duas observações separadas por aproximadamente 250 ms. Arredondado a uma casa decimal; pode ser null se a amostra for inválida. |
| `cpu.loadAverage` | Médias de carga do Linux nos últimos 1, 5 e 15 minutos. Não são porcentagens de CPU. |
| `memory.totalBytes` | Memória física total retornada por `os.totalmem()`. |
| `memory.availableBytes` | Valor MemAvailable de /proc/meminfo, convertido de KiB para bytes. |
| `memory.usedBytes` | Memória total menos disponível. Considera memória recuperável pelo Linux e não equivale à soma do RSS dos processos. |
| `disk.totalBytes` | Capacidade do filesystem montado em /. |
| `disk.usedBytes` | Blocos totais menos blocos livres, multiplicados pelo tamanho do bloco. |
| `disk.availableBytes` | Blocos disponíveis para usuários sem privilégios, convertidos em bytes. |
| `network` | Interfaces presentes em /proc/net/dev, exceto loopback (lo), com contadores acumulados RX e TX. |
| `database.sizeBytes` | Resultado de `pg_database_size(current_database())` para o banco utilizado pela API. |
| `services` | Estados das unidades systemd consultadas durante a coleta. |

O espaço reservado pelo filesystem explica por que a soma dos bytes utilizados e disponíveis pode ser menor do que a capacidade total. A métrica não abrange outros filesystems montados separadamente.

O tamanho do banco representa o banco PostgreSQL atual, incluindo suas estruturas de armazenamento; não é o tamanho exclusivo das métricas RouterOS, nem representa backups, WAL ou todo o consumo de disco do PostgreSQL.

Os contadores RX/TX e o tamanho do banco são representados como strings decimais. Os contadores não devem ser convertidos prematuramente em Number, pois podem exceder o limite de precisão inteira do JavaScript.

Falhas na leitura de memória, disco, rede ou banco resultam em null no respectivo campo, preservando os demais indicadores disponíveis. Uma resposta HTTP 200 não garante que todas as fontes tenham sido consultadas com sucesso.

## 69. Coleta, cache e controle de carga

A coleta é iniciada quando um usuário autorizado solicita o endpoint e não há uma amostra válida no cache. As fontes de métricas são consultadas em paralelo, incluindo a consulta de tamanho do banco, cujo timeout de consulta é de 2 segundos.

O resultado permanece em memória por 5.000 ms, contados a partir da conclusão da coleta, com controle de expiração por relógio monotônico (`performance.now()`).

Requisições simultâneas que chegam durante uma coleta pendente compartilham a mesma Promise. Isso evita duplicar consultas ao PostgreSQL, ao systemd e aos arquivos de /proc.

O cache é local ao processo da API e é descartado quando ele reinicia. O header HTTP no-store não desabilita esse cache interno.

Se não houver requisições ao endpoint, não há coleta periódica específica da VPS. Uma atualização do Desktop a cada 5 segundos equivale a aproximadamente 12 requisições por minuto por janela, abaixo do limite por conta em condições normais. A coleta efetiva pode ser menos frequente, conforme a expiração do cache e o tempo das consultas.

Não existe, nesta implementação, histórico persistente de CPU, RAM, disco, tráfego ou disponibilidade dos serviços da VPS.

## 70. Monitoramento dos serviços systemd

| Chave no JSON | Unidade consultada | Estado observado na homologação |
|---|---|---|
| api | mikrotik-api.service | active / running |
| monitoring | mikrotik-monitor.service | active / running |
| retention | mikrotik-retention.timer | active / waiting |
| postgresql | postgresql.service | active / exited |
| nginx | nginx.service | active / running |
| wireguard | wg-quick@wg0.service | active / exited |

A consulta utiliza as propriedades LoadState, ActiveState e SubState do systemd.

- `active / running`: unidade ativa com processo em execução.
- `active / waiting`: timer ativo, aguardando disparo.
- `active / exited`: unidade ativa após encerramento do processo de inicialização; pode ser normal para unidades de configuração ou agregadoras.
- `inactive` e `failed`: estados retornados pelo systemd que devem ser distinguidos pela interface.
- `not-found`: unidade não encontrada.
- `unknown`: falha ao consultar o estado ou ausência de informação de atividade.
- `unconfigured`: consulta da unidade WireGuard não configurada.

O estado do timer não comprova o sucesso da última execução da retenção. A unidade postgresql.service pode ser uma unidade agregadora; a consulta de tamanho do banco e o endpoint /health fornecem evidência adicional da comunicação com o PostgreSQL.

O estado active / exited do wg-quick é compatível com o funcionamento normal do WireGuard no kernel, mas não comprova que todos os peers estejam conectados ou com handshake recente. O monitoramento dos peers RouterOS continua sendo responsabilidade do módulo existente. A feature Minha VPS não enumera peers locais da VPS.

## 71. Implantação e homologação em ambiente real

A implementação foi publicada inicialmente na branch `feat/minha-vps-status` e testada na VPS Ubuntu existente.

Durante a primeira tentativa, foi feito o git fetch sem a troca efetiva da branch. Como a API ainda executava a main anterior à implementação, a rota retornou HTTP 404. Também houve uma resposta HTTP 502 imediatamente após a reinicialização, compatível com a indisponibilidade temporária do upstream durante a inicialização do Node.js.

A troca correta de branch, a execução dos testes e a reinicialização da API resolveram o problema. A configuração do .env já havia sido realizada.

Sequência operacional reproduzível para uma implantação futura, partindo da main e com a árvore de trabalho limpa:

```bash
cd /opt/mikrotik-manager/api
git status --short
git pull --ff-only origin main
npm test
```

Prosseguir somente se não houver alterações locais conflitantes e os testes forem aprovados. Conferir as duas variáveis da seção 67 antes de reiniciar a API.

```bash
sudo systemctl restart mikrotik-api.service
sudo systemctl status mikrotik-api.service --no-pager
```

Aguardar a disponibilidade HTTP antes de testar novas rotas. A indicação active do systemd, isoladamente, não garante que o Fastify já esteja aceitando conexões.

```bash
BASE="https://162.35.42.197"

for attempt in $(seq 1 10); do
    if curl -fsS --max-time 3 "$BASE/health"; then
        echo
        break
    fi
    sleep 1
done

curl -i "$BASE/vps/status"
```

Se /health continuar falhando, interromper a validação e consultar os logs da API. O teste sem token deve retornar HTTP 401. Para uma consulta autorizada, obter um access token válido pelo login existente e mantê-lo somente na sessão do terminal, na variável TOKEN:

```bash
printf 'Authorization: Bearer %s\n' "$TOKEN" |
    curl -fsS -H @- "$BASE/vps/status" |
    python3 -m json.tool
```

Não registrar senhas, tokens ou o conteúdo integral do .env na documentação. Não desabilitar a validação TLS do curl. Não é necessário reiniciar o monitor, o PostgreSQL, o Nginx ou o WireGuard exclusivamente para implantar esta feature.

### 71.1 Evidências da homologação

A coleta real foi concluída em 07/12/2026 às 16:59:59, horário de Brasília (19:59:59 UTC). Todos os grupos de métricas foram retornados sem campos indisponíveis.

| Indicador | Resultado observado |
|---|---:|
| CPUs lógicas | 1 |
| Uso instantâneo de CPU | 34,6% |
| Load average (1 / 5 / 15 min) | 0,15 / 0,09 / 0,05 |
| RAM total | 1,92 GiB |
| RAM utilizada | 604,7 MiB (30,7%) |
| RAM disponível | 1,33 GiB |
| Disco total | 37,29 GiB |
| Disco utilizado | 6,35 GiB |
| Disco disponível | 29,03 GiB |
| Tamanho do banco | 32.652.311 bytes (31,14 MiB) |
| Uptime | 708.335 segundos (8 dias, 4 horas e 45 minutos) |
| Interfaces identificadas | eth0 e wg0 |

O endpoint /health confirmou API online e banco conectado. A requisição sem token retornou HTTP 401 e a requisição autenticada com a conta autorizada retornou o JSON completo com HTTP 200.

Os valores acima constituem uma fotografia pontual da infraestrutura, não uma avaliação de capacidade, disponibilidade sustentada ou teste de carga.

## 72. Testes automatizados e regressão

Após a homologação inicial, foram acrescentados nove testes específicos com `node:test`, mantendo o padrão da suíte existente.

| Arquivo | Cenário validado |
|---|---|
| vpsRoutes.test.js | HTTP 401 sem autenticação. |
| vpsRoutes.test.js | HTTP 403 para conta não autorizada, inclusive com cache preenchido. |
| vpsRoutes.test.js | HTTP 200 para conta autorizada, incluindo Cache-Control. |
| vpsRoutes.test.js | Bloqueio com VPS_STATUS_USER_IDS vazia. |
| vpsRoutes.test.js | Expiração do cache no limite exato de 5 segundos. |
| vpsRoutes.test.js | Compartilhamento de coleta entre requisições concorrentes. |
| vpsRoutes.test.js | HTTP 429 após 30 requisições e isolamento entre contas. |
| vpsStatus.test.js | Preservação das informações disponíveis quando outras fontes falham. |
| vpsStatus.test.js | Preservação exata de contadores de 64 bits na serialização JSON. |

Os testes utilizam Fastify inject e mocks para autenticação, relógio, fontes de métricas, systemctl e consulta PostgreSQL. Não exigem acesso à VPS ou ao banco de produção.

Resultados da execução na VPS:

| Indicador | Antes | Depois |
|---|---:|---:|
| Testes | 254 | 263 |
| Aprovados | 254 | 263 |
| Falhas | 0 | 0 |

A última execução informada durou aproximadamente 5,89 segundos, sem testes cancelados ou ignorados.

Os testes isolados de rota não substituem a validação integral da autenticação JWT real. Os retornos 401 e 200 foram confirmados via HTTPS na VPS; o retorno 403, a expiração do cache, a concorrência e o rate limit foram validados pelos testes automatizados. Não foi realizado teste de carga prolongado.

## 73. Versionamento e encerramento da implementação

| Commit | Descrição |
|---|---|
| [2f8aa75](https://github.com/gabrielconstantinogh-eng/mikrotik-manager-api/commit/2f8aa75) | feat(vps): exponha métricas e estado dos serviços |
| [3a954f8](https://github.com/gabrielconstantinogh-eng/mikrotik-manager-api/commit/3a954f85f8f67e740f3091ebb3ab21962f434ea8) | test(vps): cubra acesso, cache e coleta do status |

Em 07/12/2026, os dois commits foram integrados à main por fast-forward e publicados no GitHub. Ao término da operação, main e feat/minha-vps-status apontavam para 3a954f8, sem divergências. A árvore de trabalho da VPS estava limpa.

A verificação HTTP /health posterior ao push confirmou API online e PostgreSQL conectado. Como o segundo commit acrescentava apenas arquivos de teste, não foi necessária uma nova reinicialização do processo da API.

O backend da feature é considerado homologado para o escopo do MVP, sem que isso represente uma auditoria completa de segurança ou capacidade.

## 74. Próximo marco: integração Desktop

A futura página Minha VPS deve seguir a arquitetura modular do repositório mikrotik-manager, reutilizando o cliente HTTP autenticado no processo principal do Electron, com exposição restrita via IPC/preload e componentes React.

Indicadores previstos: cards de CPU, RAM, disco, tamanho do banco, uptime, carga média, interfaces de rede e estados dos serviços.

Diretrizes para a implementação:

- Atualizar os dados a cada 5 segundos enquanto a página estiver ativa, evitando requisições sobrepostas e encerrando a atualização ao sair da tela.
- Tratar HTTP 401 pelo fluxo de autenticação existente, 403 como falta de autorização e 429 respeitando o limite da API. Ocultar ou restringir a navegação conforme o desenho de permissões do Desktop, sem substituir a autorização no backend.
- Mostrar horário da última coleta, estados de carregamento, indisponibilidade e dados parciais. Não apresentar null como zero nem unknown como serviço ativo.
- Usar unidades coerentes: MiB/GiB para medidas binárias, MB/GB para medidas decimais, e rótulos explícitos.
- Calcular uso de RAM e disco sobre os respectivos totais, tratando divisão por zero e métricas inválidas.
- Construir gráficos de CPU e rede em memória, sem pressupor histórico anterior à abertura da página.
- Interpretar os contadores RX/TX com BigInt e calcular suas diferenças entre amostras com sampledAt distintos. Descartar intervalos não positivos, amostras repetidas ou deltas negativos, que podem indicar reinício de contador.

Para a taxa de tráfego em bits por segundo:

```text
intervaloSegundos = (timestampAtual - timestampAnterior) / 1000
taxaRX_bps = (deltaBytesRecebidos * 8) / intervaloSegundos
taxaTX_bps = (deltaBytesTransmitidos * 8) / intervaloSegundos
```

Os timestamps da fórmula estão em milissegundos. Efetuar a subtração dos contadores como BigInt antes de converter a diferença para representação numérica apropriada ao gráfico. Os valores representam tráfego observado na interface, não capacidade contratada do link. Não somar indiscriminadamente eth0 e wg0, pois o tráfego encapsulado pelo túnel pode ser contabilizado em ambas.

Não está previsto nesta etapa criar tabelas de histórico da VPS, alarmes de infraestrutura, monitoramento de peers locais, métricas de swap ou temperatura, nem operações administrativas remotas sobre serviços. Essas extensões exigem requisitos e decisões próprias.

A integração com o Desktop permanece pendente. O desenvolvimento continuará em modo npm run dev até o MVP.

## 75. Fontes e limites da Parte VI

Base documental: código e commits publicados no GitHub, revisão dos módulos VPS e dos nove testes, e registros de terminal da VPS apresentados pelo desenvolvedor em 07/12/2026.

As evidências de execução dos testes, consultas HTTP e publicação Git foram fornecidas pelo desenvolvedor. A revisão da documentação e do código foi realizada pelo assistente, sem acesso SSH independente ao servidor. Nenhum resultado não executado foi registrado como concluído.

# Parte VII — Otimização de armazenamento e preparação para produção

## 76. Objetivo e diagnóstico anterior

A Fase 1 prepara o banco PostgreSQL dedicado por cliente para uma meta de
aproximadamente 100 equipamentos, com múltiplas WANs e peers WireGuard.
A VPS de referência tem 1 vCPU, 2 GiB de RAM e cerca de 40 GB de disco.

Antes desta alteração, o diagnóstico real de `monitoring_metrics` indicava
86.099 registros estimados, 7.664 KiB de dados, aproximadamente 15 MiB de
índices e 23 MiB no total. O timer executava a cada 15 minutos. A última
execução observada durou 18 ms e não encontrou dados vencidos. Essa medição
descreve o ambiente anterior à alteração.

## 77. Retenção e contrato histórico

| Resolução | Retenção padrão | Janela máxima por consulta |
| --- | ---: | ---: |
| Bruta | 2 dias | 1 dia |
| 5 minutos | 30 dias | 7 dias |
| 1 hora | 365 dias | 365 dias |

A retenção e a API histórica usam o mesmo cálculo de cortes. O corte bruto
é alinhado em 5 minutos. Os cortes das agregações são alinhados em horas.
A rotina agrega buckets completos antes de apagar a origem na mesma
transação. Cada série preserva seu escopo, unidade, soma, mínimo, máximo e
contagem. A média continua a ser a soma dividida pela contagem de amostras.
A cadência do timer permanece a mesma.

As séries históricas de bytes absolutos dos recursos e de contadores
acumulados dos peers continuam aceitas pelo endpoint histórico. Elas
retornam pontos legados disponíveis dentro da janela e resolução pedidas.
Novas leituras de estado atual não criam pontos para essas séries.
Os formatos REST, a paginação e as regras de atualidade permanecem compatíveis
com o Electron.

## 78. Migration 008 e escrita

`008_monitoring_storage_optimization.sql` usa uma transação e o advisory
lock de retenção `704005`. Registra sua aplicação em `schema_migrations`.
Ela cria `monitoring_resource_latest`, com chave primária por equipamento
e métrica, exclusão em cascata e fillfactor 80. O backfill escolhe a última
amostra válida de cada métrica absoluta, resolve empates pelo maior ID
histórico e preserva todos os registros existentes.

O coletor de recursos grava no histórico `cpu_load`, `memory_usage`,
`disk_usage` e `uptime`. Total, livre e usado de memória e disco vão para
a tabela de estado atual. A mesma transação verifica se a coleta segue
habilitada, grava os dois conjuntos e faz rollback se uma escrita falhar.
A data usada é a da observação. Valores zero são válidos, observações
indisponíveis são omitidas e o upsert aceita somente timestamps mais novos.

O coletor WireGuard mantém os acumulados de 64 bits no inventário de peers,
onde são devolvidos como strings decimais. As taxas e a idade do handshake
continuam no histórico. Novas configurações usam 60 segundos para recursos,
30 para interfaces, 30 para WAN e 60 para WireGuard. Configurações existentes
e a detecção de incidentes são preservadas.

## 79. Índices e leituras do estado atual

O índice `idx_monitoring_metrics_scope_latest` usa
`(equipment_id, interface_id, peer_id, metric_type, collected_at DESC, id DESC)`.
Ele substitui os três índices de leitura por escopo. Os prefixos de
equipamento, equipamento/interface e equipamento/interface/peer também
atendem as buscas de referências das chaves estrangeiras. A chave primária
e o índice cronológico da retenção são preservados, assim como os índices
de rollup.

Para WAN e WireGuard, a consulta usa um `LIMIT 1` lateral por tipo de
métrica e escopo, com desempate pelo maior ID. Nos recursos, a consulta
compara o estado atual com o candidato legado mais recente. Ela respeita
`as_of` nas duas fontes e prefere o estado atual no empate. Quando o
estado atual é posterior a `as_of`, a consulta ainda pode usar o legado.
A tabela nova guarda somente a última versão, portanto não permite
reconstituir snapshots absolutos anteriores que já tenham sido substituídos.

## 80. Estimativa de capacidade e diagnóstico

Num cenário com 100 equipamentos, duas WANs e dois peers por equipamento,
considerando quatro métricas de recursos a cada 60 s, seis por WAN a cada
30 s e três por peer a cada 60 s, a produção nominal é de 4,90 milhões de
amostras brutas por dia. Com buckets sempre preenchidos, isso equivale a
cerca de 9,79 milhões de linhas brutas em 2 dias, 17,74 milhões de buckets
de 5 minutos na faixa entre 2 e 30 dias e 17,69 milhões de buckets de 1 hora
entre 30 e 365 dias. As estimativas desconsideram lacunas, alinhamento dos
cortes, atrasos de retenção e outras tabelas. O estado atual tem até 600
linhas. WANs e peers adicionais aumentam a estimativa.

Essas contagens não indicam o tamanho em disco. A homologação deve medir
o tamanho de dados e índices por resolução, WAL, linhas mortas, pressão
de memória e espaço para manutenção. A Fase 1 não demonstra capacidade
para 100 MikroTiks na VPS de referência.

Execute `node scripts/monitoring-capacity-report.js` com a configuração
normal do banco. O relatório JSON usa uma transação de leitura e mostra
bytes por tabela e índice de monitoramento, tamanho do banco, estimativas
de linhas vivas e mortas, autovacuum e timestamp mais antigo de cada
resolução. A política e os cortes reportados são os definidos pelo código
em execução.

## 81. Validação e próximos passos

A suíte `npm test` inclui testes unitários de escrita, zero, métricas
ausentes e rollback. Com `MONITORING_TEST_DATABASE_URL` configurada para
um PostgreSQL descartável, a suíte também verifica as migrations até a 008,
proteção contra observações antigas, leituras legadas, WAN, WireGuard,
contadores de 64 bits, agregação e cascatas.

Em PostgreSQL 16 local, o `EXPLAIN` com 125.000 amostras sintéticas usou
o novo índice nas buscas de recursos atuais, WAN e WireGuard. A consulta
histórica bruta de recursos também usou o índice, via bitmap scan neste
cenário. O relatório de capacidade foi executado no banco sintético.
Esses testes não mediram latência sob carga, capacidade da VPS ou ganho
em relação ao ambiente anterior.

O [procedimento de homologação](docs/database-optimization.md) detalha
backup, implantação, validação e recuperação.

## 82. Homologação na VPS de laboratório — 07/12/2026

### 82.1 Versão, backup e implantação

A implementação do commit `3e5a2c15f6fd91d715d11ee1c9ac7376fe54acbe` foi
publicada na branch `feature/database-optimization`. A VPS de laboratório
dispunha de cerca de 30 GiB livres no filesystem raiz. Os serviços API e
monitoramento e o timer de retenção foram interrompidos durante a implantação.
As sete migrations anteriores estavam registradas.

O dump custom PostgreSQL anterior à 008 foi salvo em diretório protegido
de root, com permissões 600, tamanho apresentado de 732 KiB. A listagem
do arquivo e a restauração em banco descartável foram concluídas sem erro;
o banco temporário foi removido. Conservar o backup de pré-migration para
eventual recuperação. Não publicar dumps ou segredos no Git.

A primeira tentativa foi interrompida antes da DDL com EACCES ao executar
`scripts/monitoring-capacity-report.js` como mikrotik-api. A causa provável
foi a aplicação de umask 077 durante a troca de branch por root, tornando
os arquivos novos/modificados inacessíveis à conta de serviço. A correção
atribuiu grupo mikrotik-api aos arquivos alterados em src, scripts e
migrations, concedeu leitura ao grupo e leitura/travessia aos diretórios
ancestrais relevantes, e confirmou a leitura usando a conta de serviço.
O .env e o backup não tiveram suas permissões alteradas. Em novas
implantações, limitar o umask restritivo à criação dos backups e relatórios,
não ao checkout do código; verificar o acesso da conta de serviço antes
da interrupção.

### 82.2 Migration e regressão

| Indicador | Resultado observado |
|---|---:|
| Métricas brutas antes | 87.209 |
| Métricas brutas imediatamente depois | 87.209 |
| Duração da chamada psql | 0,592 s |
| Indicadores inseridos no estado atual | 6 |
| Migrations registradas após COMMIT | 8 |
| Índices de monitoring_metrics após DDL | 3 |
| Testes na VPS | 268 (267 aprovados, 1 ignorado, 0 falhas) |

A migration executou ALTER TABLE, CREATE TABLE, backfill, CREATE INDEX,
remoção dos três índices antigos, registro da versão e COMMIT. O teste
ignorado exigia MONITORING_TEST_DATABASE_URL apontando para banco
descartável; não foi executado contra o banco real. O Codex reportou
268 aprovações incluindo integração PostgreSQL 16 em seu ambiente de
teste. A suíte na VPS foi repetida após a migration, com o mesmo resultado.

O estado inicial migrado para o equipamento de laboratório continha RAM
total de 64 MiB, disponível de 26.365.952 bytes, usada de 40.742.912 bytes,
disco total de 16 MiB, livre de 3 MiB e usado de 13 MiB. Os seis timestamps
eram 2026-12-07T21:15:15.153Z.

### 82.3 Economia de armazenamento medida

Relatórios de capacidade antes da DDL e depois da reativação da coleta,
mas antes da execução manual da nova retenção:

| Componente | Antes | Depois | Variação |
|---|---:|---:|---:|
| Banco completo | 31,76 MiB | 25,79 MiB | -5,97 MiB (-18,8%) |
| Dados de monitoring_metrics | 7,59 MiB | 7,63 MiB | +0,04 MiB |
| Índices de monitoring_metrics | 15,20 MiB | 9,12 MiB | -6,08 MiB (-40,0%) |

Os relatórios foram coletados em instantes diferentes; a coleta já
havia sido reativada na segunda medição. São valores arredondados,
não um benchmark isolado de cada índice. Imediatamente após a DDL, a
PK tinha 1.928 KiB, o índice de retenção 1.000 KiB e o novo índice
composto 6.288 KiB. O pico temporário de espaço durante a DDL não foi
medido. A economia observada não é garantia de redução idêntica em
outras distribuições de métricas.

### 82.4 Reativação e validação operacional

API e Monitoring Engine iniciados às 21:18:53 UTC. O primeiro health
retornou 502 durante a inicialização; o retry às 21:18:54 UTC confirmou
online e database connected. O monitor adquiriu seu lock exclusivo e
manteve concorrência máxima de três equipamentos.

Logs das 21:42–21:44 UTC demonstraram ciclos reais com quatro métricas
de recursos, oito interfaces descobertas (quatro running), uma WAN com
duas métricas de tráfego e quatro de sondagem, um peer ativo com três
métricas WireGuard. Recursos foram coletados em intervalos observados
de 33–34 s; a configuração legada de 30 s não foi substituída pelo novo
default de 60 s. O desenvolvedor confirmou que o monitoramento no
Electron continuava funcionando. A tela Minha VPS exibiu 25,79 MiB
de banco, CPU 8% e RAM 31% às 18:46 locais. A coleta sob demanda dessa
tela não foi modificada pela otimização.

### 82.5 Retenção e critérios de encerramento da fase

O serviço de retenção foi executado manualmente às 21:44:54 UTC, com
conclusão às 21:44:55 UTC em 17 ms de rotina, zero linhas processadas
em todos os estágios e saída bem-sucedida. O timer foi reativado. A
listagem capturada imediatamente após sua partida ainda mostrava NEXT
indefinido e novo início do serviço, compatível com disparo imediato;
confirmar estado de espera e próximo horário após o término.

A migration e a coleta real estão homologadas no laboratório. A rotina
de retenção iniciou e terminou sem erro, mas esta execução não comprovou
a consolidação efetiva de amostras vencidas na VPS. Acompanhar o primeiro
ciclo com dados elegíveis e o atraso em relação aos cortes 2/30/365 dias.
Não executar nova migration, apagar dados ou forçar VACUUM FULL para
produzir um resultado artificial.

A Fase 1 está apta à integração após confirmação do timer. Permanecem
pendentes a medição de rollups reais, carga sustentada, pico de WAL,
autovacuum, otimização do Scheduler e simulação de 100 equipamentos com
múltiplas WANs e peers. A infraestrutura econômica por cliente continua
uma meta de engenharia, não uma capacidade comercial já homologada.

Fonte: saídas de terminal e confirmação da interface fornecidas pelo
desenvolvedor em 07/12/2026; revisão dos arquivos do commit pelo assistente,
sem acesso SSH ou execução independente de testes na VPS.

# Parte VIII — Disponibilidade e agendamento do Monitoring Engine (07/12/2026)

## 83. Motivação

Após a migration 008, o desenvolvedor observou atraso na indicação de
offline e online durante reboot do MikroTik de laboratório. O Scheduler
anterior dependia de recursos/interfaces e aguardava todos os workers
do ciclo; o Desktop consultava os estados a cada 30 segundos.

## 84. Implementação

O módulo engine/availabilityProbe.js usa o cliente REST existente e
GET /system/identity, com autenticação e validação TLS preservadas.
A resposta precisa conter uma identidade válida. Erros de transporte,
autenticação e TLS mantêm as categorias existentes. Falhas locais na
sondagem não são convertidas em indisponibilidade do equipamento.

O alvo de disponibilidade é 10 s após a última observação. Quando
recursos ou interfaces estão previstos, suas observações substituem
a consulta adicional. Há uma observação de estado por passagem, com
o mecanismo transacional existente e duas confirmações de incidentes.
Não são inseridas novas séries históricas de disponibilidade.
Atualizações de estado e incidentes continuam produzindo escritas e WAL.

Os intervalos configurados de recursos, interfaces, WAN e WireGuard
permanecem os mesmos. O timeout REST permanece 10 s. A disponibilidade
tem agenda própria, mas ainda compartilha a execução e o lock do
equipamento com os demais coletores.

## 85. Despacho e limites

O Scheduler reavalia a fila a cada 2 s após concluir a consulta de
agendamento, sem aguardar todos os trabalhos ativos. Seleciona apenas
equipamentos com trabalho devido e sem execução em andamento; ordena
pelo despacho menos recente. O limite de três trabalhos simultâneos
permanece, assim como o lock exclusivo global e por equipamento.
O encerramento espera os trabalhos ativos antes de fechar o pool.

A meta de 10 s não é uma garantia: filas saturadas, timeouts, sondagens
WAN e locks podem atrasar verificações. Não foi ampliada a concorrência
nem separado o pool de locks. Não há migration ou nova dependência.

## 86. Testes e homologação

Adicionados nove testes em availabilityScheduling.test.js para identidade,
erros REST e locais, reaproveitamento de coletas, agendamento, ausência
de sobreposição, reutilização de vagas e encerramento. Os testes existentes
de Scheduler foram adaptados para isolar a nova agenda.

Executar npm test sem apontar MONITORING_TEST_DATABASE_URL ao banco real.
A suíte ainda precisa ser executada na VPS ou ambiente isolado; não
registrar aprovação antes de obter a saída. Validar a unidade
mikrotik-monitor.service, coletas usuais e transições de disponibilidade
em reboot controlado do equipamento de laboratório. Comparar timestamps
do log do monitor com a percepção no Electron; o polling Desktop ainda
é de 30 s e não foi alterado nesta fase.

A implantação não exige migration; basta atualizar a revisão do monitor
em janela de teste e reiniciar seu serviço. Manter permissões de leitura
dos arquivos pela conta mikrotik-api. Em caso de regressão, voltar ao
commit anterior com os serviços pertinentes parados e reiniciar o monitor.
O teste de carga com 100 equipamentos continua pendente.

## 87. Homologação da primeira revisão e sincronização após reboot

Na VPS de laboratório, a revisão f23e250 foi testada em 07/12/2026:
277 testes enumerados, 276 aprovados, zero falhas e um ignorado (integração
PostgreSQL descartável), duração de 7,020 s. O serviço foi reiniciado às
22:18:22 UTC, com coleta de recursos, interfaces, WAN e WireGuard observada.

| Evento | Horário UTC |
|---|---|
| Status online -> offline | 22:20:11.535 |
| Incidente equipment_unreachable aberto | 22:20:33.446 |
| Status offline -> online | 22:20:57.968 |
| Incidente encerrado (duração registrada 46 s) | 22:21:10.337 |
| Nova amostra de recursos | 22:21:16.355 |

O instante de início do reboot e o momento exato de retorno do REST não
foram medidos; não inferir latência absoluta de detecção desses timestamps.
A próxima coleta de recursos ocorreu 18,387 s após o estado online.
O desenvolvedor observou atraso na atualização visual e uptime anterior
ao reboot até a próxima amostra. O Desktop ainda consultava a cada 30 s.

A revisão seguinte antecipa recursos após uma transição persistida de
offline para online quando ainda não houve coleta de recursos na mesma
passagem: marca recursos como imediatamente devidos e retorna antes de
WAN/WireGuard, mantendo seus agendamentos. O próximo despacho elegível
recolhe hardware; o prazo depende do trabalho e das vagas disponíveis.
Não cria uma segunda amostra no mesmo ciclo se recursos já foram
coletados. Não antecipa em caso de persistência ignorada. A coleta
antecipada é uma nova observação independente e pode confirmar recuperação
mais cedo; a exigência de duas observações permanece. Não há alteração
de esquema nem aumento da cadência periódica de escrita histórica.

Foram acrescentados três testes de regressão para recuperação antecipada,
ausência de duplicação e persistência ignorada. A suíte desta revisão e
novo reboot controlado ainda devem ser homologados. Em paralelo o
Desktop passa a consultar as telas de estado a cada 5 s, sem provocar
coletas no RouterOS. O uptime permanece um valor observado, não estimado.

## 88. Homologação da recuperação antecipada e sincronização Desktop

A revisão cd754bf5747b4d6f585c13b5bbd9ee5903f32d85 foi homologada na VPS
de laboratório em 07/12/2026. A suíte executada pelo desenvolvedor reportou
280 testes, 279 aprovados, zero falhas, zero cancelados e um ignorado
(integração PostgreSQL descartável), em 6,699729694 s.

| Evento do segundo reboot | Horário UTC |
|---|---|
| Estado online -> offline | 22:33:07.750 |
| Timeout de recursos | 22:33:19.738 |
| Incidente equipment_unreachable aberto (ID 5) | 22:33:19.765 |
| Estado offline -> online | 22:33:32.197 |
| Agendamento antecipado de recursos | 22:33:32.197 |
| Nova coleta de quatro métricas de recursos | 22:33:33.957 |
| Incidente encerrado (duração registrada: 24 s) | 22:33:33.969 |
| WireGuard ignorado por interface_inventory_stale | 22:33:34.258 |
| Inventário de interfaces atualizado | 22:33:50.016 |
| Sondagem WAN retomada | 22:33:54.556 |

O intervalo entre o log de recuperação e o log da nova amostra de
recursos caiu de 18,387 s no primeiro reboot para 1,760 s no segundo,
redução observada de 16,627 s (90,4%, razão aproximada de 10,45).
São dois ensaios individuais, não benchmark estatístico nem garantia
de latência. Não foram medidos o instante exato da perda/retorno REST
nem o atraso visual em segundos. A duração do incidente reflete as
observações usadas pelo mecanismo de confirmação, não o tempo físico
exato de reboot.

O bloqueio WireGuard por inventário antigo preservou a regra de
atualidade. O trecho termina após a atualização de interfaces e a
retomada WAN; não comprova uma nova coleta WireGuard após o reboot.
Antes da queda, a coleta WireGuard estava funcionando.

O desenvolvedor confirmou que o Electron atualizado na branch
feature/monitoring-sync (commit c9c729c) acompanhou corretamente as
mudanças. O polling das telas de estado e do detalhe de recursos passou
de 30 para 5 s, utilizando os endpoints existentes. Incidentes, rede
e histórico preservam suas cadências. A coleta antecipada é adicional
quando necessária, não altera os intervalos periódicos nem o esquema.

A Fase 2 e a sincronização Desktop estão homologadas no escopo do
laboratório e prontas para integração às respectivas linhas de
desenvolvimento. A capacidade de 100 equipamentos, a pressão sobre o
pool e o WAL, o efeito das leituras mais frequentes e a latência sob
saturação permanecem pendentes de testes de carga. Não há necessidade
de nova migration. O próximo marco é um simulador RouterOS isolado e
um benchmark progressivo com cenários de latência, indisponibilidade,
múltiplas WANs e peers.

Fonte: logs, resultado de npm test e confirmação visual fornecidos
pelo desenvolvedor; não houve acesso SSH independente do assistente.

## 89. Terceiro reboot — validação visual lado a lado

Em 07/12/2026, com a revisão f021f33 (somente documentação em relação
à revisão cd754bf), a suíte foi repetida na VPS: 280 testes, 279 aprovados,
zero falhas e um ignorado conforme previsto, duração de 5,991601284 s.
O desenvolvedor reiniciou o MikroTik pelo WinBox, mantendo o journal
e o Electron lado a lado, e relatou diferença visual de cerca de 1 s
entre o log e a atualização do estado offline e dos recursos. Trata-se
de estimativa observacional, não cronometragem instrumentada nem SLA.

| Evento | Horário UTC |
|---|---|
| Online -> offline | 22:42:28.211 |
| Coleta de recursos | 22:42:48.032 |
| Inventário de interfaces | 22:42:48.304 |
| Offline -> online | 22:42:48.316 |
| Retomada da WAN | 22:43:01.377 |
| Retomada WireGuard, um peer ativo | 22:43:04.431 |

A coleta de recursos precedeu a publicação do estado online em 284 ms,
sem necessidade de antecipação adicional. O intervalo entre os estados
observados foi 20,105 s; não equivale à duração física do reboot. Não
consta abertura de incidente no trecho, comportamento compatível com
a exigência de duas falhas consecutivas. A WAN retornou com quatro
métricas de sondagem e zero de tráfego nesta primeira coleta; WireGuard
retornou com uma métrica. Não se infere deste trecho que todas as séries
de taxas tenham voltado a ser preenchidas. A retomada da coleta WireGuard,
pendente na evidência da seção 88, foi observada neste ensaio.

A homologação funcional permanece aprovada para o laboratório, sem
necessidade de repetir reboot ou alterar a frequência de coleta agora.
O próximo marco permanece o simulador isolado e o benchmark de capacidade.
A latência sob carga e a capacidade para 100 equipamentos não estão
comprovadas. Evidências fornecidas pelo desenvolvedor; não houve execução
independente na VPS pelo assistente.

---

# Parte IX — Throughput, simulador e consolidação da API (07/12/2026)

## 90. Escopo e rastreabilidade

A fase sucede a homologação da disponibilidade e da migration 008.
O objetivo é reduzir a espera do Scheduler e o custo de sessões PostgreSQL
sem aumentar os intervalos periódicos de coleta ou enfraquecer os locks.
A versão de referência é 2d6cbb5914f43f465f800abe23cf443861749c4c.

| Revisão da API | Conteúdo |
|---|---|
| 058663b0f0015d4fb6cfd8e9a02400c32b452184 | Throughput V1: configuração, cadência e sondagens paralelas |
| 51d20adedba4dfe5c7925dcb5448c4a11b842c25 | Throughput V2: reutilização segura e instrumentação de locks |
| ecaf5bd937258a5f096abf6beeeaac982ac6a946 | Correção da estrutura de testes preexistentes |

A branch feature/monitoring-throughput contém essas três revisões.
Não há migration 009, alterações de dependências ou contratos HTTP novos
nesta fase. O Electron não precisa ser atualizado para consumir a API.

O [repositório do simulador](https://github.com/gabrielconstantinogh-eng/mikrotik-manager-simulator)
mantém a implementação e os relatórios na branch feature/simulator-core,
revisão 0ab293c217463b4bf635ca20627013308afa58fb. O laboratório usou
Docker em rede none, PostgreSQL descartável, Node 22, identidade TLS
sintética, sem montar volumes ou credenciais operacionais. A VPS
operacional tem um núcleo lógico e aproximadamente 1,9 GiB de RAM.
Os limites usuais do laboratório foram 0,5 vCPU, 768 MiB, sem swap
adicional e 128 PIDs. Simulador, Engine, banco e leitores compartilham
esses limites. Não é uma medição isolada da API HTTP nem da VPN real.

## 91. Configuração e mudanças do Engine

As opções são opt-in, lidas do ambiente do processo. Sem defini-las,
os parâmetros do Engine e do pool preservam a configuração anterior.
A instrumentação e a confirmação de liberação de locks também existem
no código novo quando o reuso está desativado.

| Variável | Padrão | Faixa aceita | Perfil experimental |
|---|---:|---:|---:|
| DB_POOL_MAX | 10 | 10–40 | 32 |
| MONITORING_WORKERS | 3 | 1–12 | 12 |
| MONITORING_TICK_MS | 2000 | 250–5000 | 250 |
| MONITORING_START_CADENCE | 0 | 0 ou 1 | 1 |
| MONITORING_PARALLEL_PING | 0 | 0 ou 1 | 1 |
| MONITORING_REUSE_LOCK_CONNECTIONS | 0 | 0 ou 1 | 1 |

Valores inválidos são rejeitados. O pool deve ter pelo menos
2 * workers + 4 conexões: lock global, lock por equipamento,
conexão adicional por worker para transações e três vagas de margem.
Cada processo tem seu próprio pool; conferir o limite global do servidor
PostgreSQL e os outros serviços antes de aumentar DB_POOL_MAX.

A agenda de recursos, interfaces, WAN e WG pode usar a referência do
início da coleta, sem adicionar sistematicamente a duração ao intervalo.
Uma coleta prolongada tem espera mínima de até 500 ms após terminar.
Não se trata de deadlines absolutos, nem de catch-up ilimitado.
A disponibilidade continua compartilhando o worker e lock com as demais
coletas, com alvo de 10 s. A prioridade de recuperação do capítulo 87
permanece. O paralelismo opcional executa os dois destinos de ping de
uma WAN juntos; as WANs continuam sequenciais dentro do equipamento.
Não há mudança de timeout, segurança TLS ou política 2/30/365 dias.

O reuso de sessões de lock de equipamento (chaves negativas) só ocorre
após pg_advisory_unlock retornar true e pg_locks confirmar ausência de
advisory locks concedidos na sessão. Sessões em estado incerto, erro,
lock ocupado, perda ou lock residual são descartadas. O lock global
continua dedicado e descartável. getLockStats fornece contadores
cumulativos e tempos de aquisição/liberação; connectCount representa
empréstimos, não novas conexões físicas. O benchmark registra também
eventos connect/remove do pg.Pool. Ver
[configuração de throughput](docs/monitoring-throughput.md) e
[reutilização de locks](docs/monitoring-lock-reuse.md).

## 92. Benchmarks de referência e otimização

Ensaios saudáveis com duas WANs e cinco peers por equipamento,
80 ms de atraso REST sintético e 750 ms adicionais nas respostas ping.
Três leitores do overview; duração nominal de 180 s para 10 MKs e
300 s para 25/100 MKs. V1 e V2 usam os parâmetros experimentais da
seção 91, com reuso desabilitado na V1 e habilitado na V2.

| Cenário | Métricas | Hardware P95 (s) | WAN P95 (s) | WG P95 (s) | CPU aproximada |
|---|---:|---:|---:|---:|---:|
| Original 10 MKs | 1.066 | 68,05 | 39,92 | 66,39 | 6,7% |
| Original 25 MKs | 3.402 | 82,07 | 51,99 | 83,98 | 7,2% |
| Original 100 MKs | 5.030 | 136,17 | 136,22 | 136,21 | 8,5% |
| V1 100 MKs, 0,5 vCPU | 19.748 | 66,68 | 37,35 | 72,05 | 43,1% |
| V1 100 MKs, 0,75 vCPU | 20.036 | 62,23 | 34,04 | 66,41 | 45,2% |
| V2 100 MKs, 0,5 vCPU | 20.148 | 61,17 | 32,42 | 65,43 | 27,4% |

CPU aproximada = tempo acumulado de CPU do cgroup dividido pela duração
reportada pelo runner, incluindo custo de inicialização; não é a CPU
total da VPS. O original subcoletou, portanto a CPU baixa não comprova
capacidade. As durações efetivas variam. Em V1 0,75 vCPU houve relato de
uma atualização indisponível da página Minha VPS, sem causa confirmada.
Não aumentar a cota do laboratório no host operacional indiscriminadamente.

Na V2, o P95 WAN caiu 76,2% frente ao original de 100 equipamentos;
o volume cresceu aproximadamente 4 vezes. Frente à V1 com a mesma cota,
a CPU média estimada caiu 36,4%, e P95 de leitura caiu de 191,49 para
75,02 ms. Pico de RAM V2 268,13 MiB. Foram 4.124 aquisições, 4.123
devoluções ao pool e 34 novas conexões físicas no benchmark antes da
liberação final do lock global. Zero perdas ou erros de locks.
Não houve erros de coleta/leitura ou OOM nos ensaios saudáveis.
100 estados efetivos online nas duas últimas amostras V2.

## 93. Latência, topologia e resiliência

| Cenário V2, 100 MKs | 20 ms | 80 ms | 135 ms | Filiais, 135 ms | Falhas, filiais |
|---|---:|---:|---:|---:|---:|
| Métricas | 20.268 | 20.148 | 20.064 | 19.139 | 22.924 |
| Hardware P95 (s) | 60,67 | 61,17 | 61,39 | 68,38 | 69,50 |
| WAN P95 (s) | 32,55 | 32,42 | 33,19 | 35,62 | 36,04 |
| WG P95 (s) | 64,11 | 65,43 | 65,88 | 68,22 | 70,86 |
| Idade máxima status na última amostra ativa (s) | 9,91 | 10,24 | 10,22 | 9,84 | 17,53 |
| P95 leitura interna (ms) | 73,67 | 75,02 | 31,58 | 53,22 | 84,28 |
| CPU aproximada (%) | 28,3 | 27,4 | 26,8 | 25,7 | 26,0 |

Os cenários de latência usam 2 WANs/5 peers. O perfil de filiais usa
3 WANs, 1 peer, 2 LANs físicas, bridge e interface WG por equipamento,
2 VLANs em cada terceiro equipamento (766 interfaces previstas).
O ensaio de falhas dura 360 s nominais, contra 300 s nos saudáveis.
Os atrasos artificiais não representam RTT/TLS/WireGuard completos,
jitter ou perda real; não justificam migração de VPS por si sós.

Foram injetados reboot, timeout, perda de pacotes de aproximadamente
67% e erro de autenticação por 90 s em quatro dispositivos.
Três incidentes de disponibilidade/autenticação foram registrados e
resolvidos. Os retornos observados para reboot, timeout e autenticação
ocorreram aproximadamente 7,82/10,09/9,07 s após o fim das falhas
injetadas; timestamps de incidentes refletem observações confirmadas,
não instante exato de exibição. Todos os 100 terminaram online,
sem incidentes abertos, sem erros de leitura/locks ou OOM.
Houve 11 registros de erro de coleta, sem categorização individual
disponível no trecho fornecido. Não há estatística separada dos
96 equipamentos sem falhas injetadas.

Os alertas de qualidade WAN continuam intencionalmente bloqueados
sem comprovação do caminho (pathVerified:false na descoberta).
Não habilitar artificialmente a flag. É necessário verificar isolamento
das sondagens por WAN no RouterOS real antes de homologar alertas
de perda, latência e internet indisponível.

Metas 60/30/60 s, disponibilidade 10 s, tolerâncias experimentais
66/33/66 s, idade do status 12 s na amostra ativa e leitura P95 250 ms.
As cadências dos cenários de filiais e falhas excederam essas
tolerâncias; WAN a 135 ms no perfil 2/5 excedeu 33 s em 0,19 s.
A recuperação foi validada nos casos testados, não um SLA de frota.
Não confundir cobertura de séries com cobertura temporal completa.

## 94. Retenção e capacidade de armazenamento

No laboratório, 1.040.600 registros sintéticos foram inseridos em
58,55 s. O serviço real de retenção processou 1.036.300 brutos em
11 rodadas, tempo acumulado de 57,504 s. Restaram 4.300 brutos,
60.000 rollups de 5 minutos e 5.000 horários, total 69.300 linhas
ativas (redução de 93,34%). Preservados count/sum/min/max por série,
dados recentes, expiração de 400 dias e idempotência (reexecução
sem trabalho em 62 ms). Código de saída 0.

O banco aumentou de 275.905.895 para 353.082.727 bytes; a relação
bruta, incluindo índices, permaneceu aproximadamente 254,5 MiB.
DELETE não devolve automaticamente espaço ao filesystem. VACUUM
normal permite reuso; não automatizar VACUUM FULL em produção.
O desenvolvedor observou cerca de 3 pontos percentuais adicionais
de uso do disco durante o ensaio e redução ao remover o container.
Não houve medição isolada do pico de WAL.

Para 100 MKs com 3 WANs/1 peer e cadência nominal 60/30/60:
6.192.000 amostras/dia, 64.500 por 15 minutos, contra o limite bruto
teórico de 100.000 por execução ou 9.600.000/dia. Em regime ideal,
12.384.000 brutos (2 dias), 20.160.000 rollups 5 min (28 dias),
20.100.000 rollups horários (335 dias), total 52.644.000 linhas.
A amostra inicial mediu aproximadamente 256,44 bytes por linha bruta
com índices, sugerindo 2,96 GiB para a faixa bruta. Hipóteses de
300/500/800 bytes efetivos por rollup resultam em 14,21/21,71/32,95 GiB
para bruto + rollups. Não são medições de rollups em regime,
excluem WAL, backups, SO, outros dados e margem. Um disco de 38 GiB
não está homologado para um ano de retenção nesse perfil. Medir
autovacuum, WAL, backlog, retenção concorrente e ocupação efetiva.
Usar o relatório de capacidade da seção 80.

## 95. Testes e estado da homologação

A suíte corrigida ecaf5bd, executada em Docker Node 22, reportou
297 testes, 296 aprovados, zero falhas/cancelamentos, um skip e
saída 0 em 14,490 s. A correção separou 14 subtestes indevidamente
aninhados em três arquivos preexistentes, sem alterar asserções ou
código operacional. Depois, seis testes de integração PostgreSQL
passaram em 1,368 s, sem skips: o teste da migration 008 que havia
sido ignorado e cinco testes reais de lock (reuso de backend, exclusão
mútua coleta/configuração, lock global, lock residual, perda real
de backend). Total de 302 testes distintos aprovados.
Não executar a integração contra o banco operacional.

O código está apto à consolidação com opções opt-in; a capacidade
comercial não está homologada. O benchmark saudável de referência
e as verificações de integridade passaram, mas a topologia de
filiais, cadências sob falha, isolamento WAN, retenção concorrente
e armazenamento anual continuam com ressalvas. A implantação desta
revisão no serviço real ainda precisa ser verificada.

## 96. Implantação conservadora e rollback

A revisão não exige alteração de esquema ou instalação de novas
dependências. Sincronizar a main somente com worktree limpa e
fast-forward. Registrar o SHA anterior (2d6cbb5 na referência),
preservar .env, backups, permissões e configuração systemd.
Não apontar MONITORING_TEST_DATABASE_URL ao banco operacional.
Executar npm test e verificar 297 testes, 296 aprovações, um skip,
zero falhas/cancelamentos. Conferir leitura dos arquivos pela
conta mikrotik-api. Em janela controlada, reiniciar API e monitor,
validar /health, serviço do monitor, timer de retenção e Electron.
Não reiniciar Docker, WireGuard ou PostgreSQL para esta atualização.

Primeiro usar os padrões existentes, sem copiar as seis variáveis
experimentais para .env ou systemd. Caso existam overrides, revisar
antes da implantação. Depois de validar a versão, habilitar opções
gradualmente; reuso de locks pode ser habilitado separadamente.
Não copiar o perfil 12 workers/pool 32 de laboratório para produção
sem avaliar quantidade de dispositivos e conexões globais. Se houver
regressão, parar os serviços API/monitor, voltar temporariamente ao
SHA anterior (checkout detached, sem reset/push forçado), restaurar
configuração anterior caso alterada e reiniciar/validar ambos.
Não há migration a reverter. O merge Git não implanta automaticamente.

## 97. Referências de laboratório e próximos marcos

Relatórios versionados no simulador, branch feature/simulator-core:
[benchmarks de referência](https://github.com/gabrielconstantinogh-eng/mikrotik-manager-simulator/tree/feature/simulator-core/docs),
[throughput V2](https://github.com/gabrielconstantinogh-eng/mikrotik-manager-simulator/blob/feature/simulator-core/docs/benchmark-100-throughput-v2.md),
[homologação PostgreSQL](https://github.com/gabrielconstantinogh-eng/mikrotik-manager-simulator/blob/feature/simulator-core/docs/homologacao-postgresql.md),
[latências](https://github.com/gabrielconstantinogh-eng/mikrotik-manager-simulator/blob/feature/simulator-core/docs/benchmark-comparacao-latencias.md),
[filiais](https://github.com/gabrielconstantinogh-eng/mikrotik-manager-simulator/blob/feature/simulator-core/docs/benchmark-100-filiais.md),
[resiliência](https://github.com/gabrielconstantinogh-eng/mikrotik-manager-simulator/blob/feature/simulator-core/docs/benchmark-resiliencia-retencao.md),
[retenção em escala](https://github.com/gabrielconstantinogh-eng/mikrotik-manager-simulator/blob/feature/simulator-core/docs/benchmark-retencao-escala.md).

O desenvolvedor confirmou a limpeza do Docker após a rodada.
Preservar logs, repositório e backups; imagens podem ser reconstruídas
pelas revisões arquivadas, sujeito à disponibilidade das dependências.
Retomar o MVP do Electron após validar o deploy da API. A branch
do simulador e as branches Desktop não são alteradas por este merge.

Fonte: logs e observações fornecidos pelo desenvolvedor em 07/12/2026
BRT (alguns logs em 08/12 UTC), revisão dos arquivos GitHub.
Não houve execução independente de testes ou acesso SSH pelo assistente.

## 98. Provisionamento automático — etapa 1 (08/12/2026)

Fundação em branch feature/device-provisioning; não implantada.
Migration 009, pool explícito vazio, reserva concorrente com proteção
contra colisão no cadastro manual, token de uso único armazenado como
hash, cancelamento e auditoria. Rotas administrativas opt-in com
allowlist; ativação pública, agente WireGuard, certificados, script
RouterOS, assistente Electron e gateway ficam para próximas etapas.
Ver [documentação e testes](docs/provisionamento-etapa-1.md).

Homologação em 08/12/2026: revisão f9168da, 308 testes, 307 aprovados,
zero falhas/cancelamentos, um skip previsto da integração de armazenamento
008. Todos os 11 novos testes passaram, incluindo PostgreSQL 16 real
com migrations 001–009 e reservas concorrentes. Suíte 8,200 s;
integração 009 519,775 ms. Ambiente descartável; não implantado.
Próximo marco: gerenciamento seguro de peers WireGuard.

## 99. Provisionamento — etapa 2: WireGuard Agent

Migration 010, estado desejado/observado persistente, adapter wg restrito,
reconciliação de peers próprios e revogação controlada, runner opt-in.
Sem implantação, sem endpoint público e sem alterações do hub operacional.
Ver [arquitetura, limites e testes](docs/provisionamento-etapa-2-wireguard.md).

Homologação em 08/12/2026: revisão b4c3c5c, suíte 318 testes,
316 aprovados, zero falhas/cancelamentos, dois skips previstos,
8,737 s. Teste kernel separado 1/1 aprovado, 314,406 ms no total.
Dez novos testes aprovados; 317 distintos nesta rodada. Migration
010 em PostgreSQL real (524,718 ms), kernel real em namespace
isolado (202,424 ms de teste), sem handshake com MikroTik. As duas
integrações usam mocks na outra fronteira; runner ponta a ponta,
serviço supervisionado, privilégios mínimos e isolamento operacional
permanecem pendentes. Nenhuma implantação operacional.

## 100. Provisionamento — etapa 3: serviço supervisionado e isolamento

Templates de hub e agente systemd, timer, role SQL restrita e socket Unix,
namespace dedicado, nftables com encaminhamento bloqueado e teste integrado
real de PostgreSQL/runner/handshakes/isolamento. Porta UDP proposta 51821,
sem mudanças no host ou VPN atual. Laboratório homologado; implantação
operacional e execução real das unidades systemd ainda pendentes.
O monitor/gateway ainda necessita transporte interno para a rede isolada.
Ver [arquitetura e homologação](docs/provisionamento-etapa-3-runtime.md).

Homologação 08/12/2026: revisão 454458c, 321 testes, 318 aprovados
na suíte (9,350 s), zero falhas/cancelamentos, três skips previstos.
Kernel isolado e runtime integrado aprovados separadamente (1/1 cada).
320 testes distintos aprovados nesta rodada, incluindo três novos.
Runtime PostgreSQL/runner/WireGuard real: dois handshakes, isolamento
nftables, portas permitida/bloqueada, recuperação e revogação.
Templates systemd apenas testados estaticamente; peer auth OS,
conta/capabilities reais, boot e RouterOS ainda não homologados.
Próximo marco recomendado: transporte interno restrito para o monitor.

## 101. Provisionamento — etapa 4: transporte interno REST

Migration 011 vincula equipamentos provisionados às reservas e preserva
rota legada. Broker TCP restrito a REST 8443 por socket Unix, role
SQL de leitura própria, TLS verificado fim a fim no cliente REST,
sem fallback direto. Template systemd desabilitado; integração de
laboratório ampliada para coleta real. Homologado em laboratório, não implantado.
Ver [arquitetura e homologação](docs/provisionamento-etapa-4-monitoramento.md).

Homologação 08/12/2026: revisão 8b31b3a, 22/22 testes focados
(652,620 ms) e runtime integrado 1/1 (27,143 s), zero falhas,
cancelamentos ou skips. Total 23/23 nesta rodada. Migrations 001–011,
TLS fim a fim, SAN/CA inválidos rejeitados, coleta cpu_load=7 persistida,
revogação de novas conexões e restauração do peer remanescente.
Stub Linux, não RouterOS físico; systemd/peer auth/escala pendentes.
Suíte completa de 326 testes reservada à consolidação futura.
Próximo marco: certificados TLS e bootstrap seguro.

## 102. Provisionamento — etapa 5: Certificate Manager

Migration 012, emissão CSR vinculada à reserva, CA dedicada protegida,
certificados de 90 dias, elegibilidade de renovação a 30 dias, revogação
verificada por fingerprint no TLS do monitor isolado. Contrato local
opt-in e role própria; sem bootstrap público ou implantação. Núcleo homologado em laboratório.
Ver [arquitetura e homologação](docs/provisionamento-etapa-5-certificados.md).

Homologação 08/12/2026: revisão 2c95656, testes focados 28/28
(3,444 s) e runtime integrado 1/1 (28,813 s). Total 29/29,
zero falhas, cancelamentos ou skips. Migrations 001–012,
emissão real, coleta CPU=7, revogação e recusa do certificado antigo.
Renovação automática instalada, RouterOS físico, proteção operacional
CA e bootstrap continuam pendentes. Suíte completa 332 declarações
reservada à consolidação. Próximo marco: bootstrap seguro e script RouterOS.

## 103. Provisionamento — etapa 6A: bootstrap seguro

Migration 013, claim de uso único transacional, gerador RouterOS
conservador de túnel, listener de prova pelo WireGuard, expiração
controlada e auditoria. Sem ativação completa, CSR/REST ainda
pendentes, não implantado. Backend homologado em laboratório.
Ver [arquitetura e homologação](docs/provisionamento-etapa-6a-bootstrap.md).

Homologação 08/12/2026: focados 8/8 em db077b5 (659,008 ms),
runtime 1/1 em d98fb89 (28,985 s), total acumulado 9/9.
Correções de encerramento e fixture TCP; migrations 001–013,
prova WireGuard, isolamento, TLS, coleta, revogação e expiração
aprovados. Script RouterOS ainda não executado em equipamento real.
Suíte integral 340 declarações reservada à consolidação.
Próximo incremento 6B: entrega de certificado e configuração REST.

## 104. Provisionamento — etapa 6B: entrega TLS e REST

Migration 014, credencial de monitoramento cifrada na reserva,
fila de CSR autorizada pelo túnel, worker de assinatura separado,
gerador RouterOS estendido e informe de instalação. Expiração de
sessões 6B não vinculadas, sem ativação automática. Não implantado,
backend homologado em laboratório. Ver [documentação](docs/provisionamento-etapa-6b-entrega-tls.md).

Homologação 08/12/2026: revisão d575b2c, focados 21/21
(2,917 s) e runtime 1/1 (30,243 s), total 22/22. Zero falhas,
cancelamentos ou skips. Migrations 001–014, CSR pelo túnel,
worker separado, entrega idempotente, credencial cifrada,
informe REST, coleta, revogação e expiração aprovados.
Vínculo criado somente no laboratório; RouterOS físico,
ativação definitiva e serviços operacionais pendentes.
Suíte integral 347 declarações reservada à consolidação.

## 105. Provisionamento — etapa 7: Activation Service

Migration 015, autorização pré-cadastro restrita por reserva, verificação
TLS/REST independente, primeira coleta e vínculo em transação única,
transferência de credencial cifrada, recibo idempotente e auditoria.
POST de operador opt-in; futuro assistente aciona a operação ao receber
rest_reported. Sem gateway administrativo ou implantação. Backend homologado em laboratório.
Ver [documentação](docs/provisionamento-etapa-7-ativacao.md).

Homologação 08/12/2026: revisão 4b50621, testes focados 43/43
(4,508 s) e runtime 1/1 (31,245 s), total 44/44, zero falhas,
cancelamentos ou skips. Migrations 001–015, ativação atômica,
rollback, concorrência, primeira coleta e proteção contra expiração
aprovados. Fluxo principal do backend homologado em Linux;
RouterOS real, serviços operacionais e gateway pendentes.
Suíte integral estimada de 353 declarações reservada à consolidação.
