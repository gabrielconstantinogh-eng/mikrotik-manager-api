# Configuração do servidor Ubuntu — MikroTik Manager

> Documentação operacional da preparação da VPS, instalação e publicação da API, banco de dados, HTTPS e renovação automática de certificados.
>
> **Estado documentado em:** 29/11/2026  
> **Servidor:** Ubuntu 24.04  
> **IP público:** `162.35.42.197`  
> **Diretório da API:** `/opt/mikrotik-manager/api`  
> **Serviço systemd:** `mikrotik-api.service`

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
