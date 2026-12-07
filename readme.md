# Configuração do servidor Ubuntu — MikroTik Manager

> Documentação operacional da preparação da VPS, instalação e publicação da API, banco de dados, HTTPS e renovação automática de certificados.
>
> **Implantação inicial:** 29/11/2026  
> **Última atualização:** sessão de 06/12/2026 — regressão e endurecimento (UTC−3)  
> **Servidor:** Ubuntu 24.04  
> **IP público:** `162.35.42.197`  
> **Diretório da API:** `/opt/mikrotik-manager/api`  
> **Serviços systemd:** `mikrotik-api.service`, `mikrotik-monitor.service`, `mikrotik-retention.service` e `mikrotik-retention.timer`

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
