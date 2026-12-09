# Provisionamento — etapa 6A: bootstrap seguro e gerador RouterOS

Base homologada: d9dd5f4. Incremento 6A implementa a prova de túnel.
Não é ativação completa. Não habilitar em produção.

## Fluxo
1. Operador autenticado/allowlist chama POST /provisioning/bootstrap/scripts
   com name/description. Reserva IP e recebe script individual uma vez,
   sem cache. Token de reserva 30 min, token de prova independente 256 bits.
2. Script RouterOS cria interface wg-mkm desabilitada, chave local,
   IP /32 e rota explícita apenas ao hub 10.10.0.1/32, peer fixado
   pela chave pública do hub, porta UDP 51821, keepalive 25s.
3. POST /provisioning/bootstrap/claim via HTTPS público validado,
   sem redirects. ID, token, proofToken e chave pública WG no corpo.
   Uma transação consome token de ativação, grava chave pública,
   cria estado desejado do peer e sessão (somente hash da prova),
   com prazo de 15 min e auditoria. Replay recusado; resposta perdida
   exige abortar pelo operador e gerar nova reserva, não repetir a chave.
4. Agent instala peer /32. Router habilita a interface após conferir
   resposta claim e tenta POST http://10.10.0.1:8787/proof pela VPN.
   HTTP interno é protegido pela criptografia/autenticação WireGuard
   (hub fixado pelo script); não é HTTP exposto nem desabilitação
   da validação HTTPS pública. Firewall/router e rotas limitam o
   caminho. Listener verifica inode/dev do namespace nomeado mkm-vpn
   (criado por root; o teste garante isolamento do PID 1) e vincula
   apenas ao IP do hub;
   consulta endereço real do socket e token hash. WireGuard AllowedIPs
   /32 impede outro peer de reivindicar o IP. Não confiar em XFF.
   Prova aceita somente reserva/key_received, peer present/installed,
   pool habilitado, sessão dentro do prazo e não abortada. Repetição
   válida retorna sucesso sem duplicar auditoria.
5. Estado tunnel_proven significa posse de WG e credencial de prova
   demonstradas naquele instante, não identidade física, TLS ou
   equipamento ativo. Não cria equipments/monitoring_settings.
   Não recebe CSR nem acessa a CA nesta etapa. Next: 6B entrega de
   certificado, conta REST restrita e confirmação de instalação.
   Depois confirmação TLS/REST e primeira coleta, ativação definitiva.

## Rotas/estado
Operador: POST /provisioning/bootstrap/scripts, GET
/provisioning/bootstrap/:id, POST /provisioning/bootstrap/:id/abort.
Pública: POST /provisioning/bootstrap/claim (token de uso único).
Listener separado: POST /proof, sem proxy público. Limites de corpo,
rate limit por usuário/IP, no-store; não registrar corpo/segredos.
Nginx atual usa trustProxy false: claim pode compartilhar limite
por IP do proxy; ajustar somente após revisão de trusted proxy.
A API existente só registra rotas se PROVISIONING_ENABLED=1 e
MKM_BOOTSTRAP_ENABLED=1, allowlist de operadores. Config admin:
MKM_BOOTSTRAP_HTTPS_ORIGIN=https://<origem pública sem caminho>,
MKM_BOOTSTRAP_HUB_ENDPOINT=<IPv4 hub>,
MKM_BOOTSTRAP_HUB_PUBLIC_KEY=<chave pública dedicada>.
Não usar a chave do hub legado. HTTPS precisa certificado
válido para origem e confiança do RouterOS, relógio correto.
Não instalar nem abrir UDP 51821 nesta etapa.

Migration 013: sessão 1:1, hash, prazo, proven_at, aborted_at.
Funções SECURITY DEFINER com search_path fixo, PUBLIC EXECUTE
revogado. Criar role mkm_bootstrap_proof com EXECUTE apenas
na função de prova; conta/peer auth e revisão PUBLIC pendentes.
Agente recebe EXECUTE da função de expiração; flag
WIREGUARD_AGENT_BOOTSTRAP_ENABLED=1 faz expirar sessões não
comprovadas antes de cada ciclo, solicitando remoção do peer,
sem reciclar IP. Operador pode abortar sessões pré-cadastro,
inclusive provadas. Sessões provadas ainda requerem finalização
ou abort explícito; prazo invalida prova mas não remove peer
provado automaticamente nesta versão. Expiração só opera se
agente executa ciclos. Não é limpeza local do RouterOS.
Sem novo endpoint de assinatura/credenciais. Nenhuma alteração
na CA ou no monitor.

## Script conservador
Sem interpolar nome/descrição, apenas valores validados.
Recusa interface wg-mkm/regras existentes, IP de gerenciamento já
existente, rota sobreposta à
10.10.0.0/24 (exceto default) e roteamento por política/marcas.
Não usar no laboratório atual com wg-ubuntu/10.10.0.0/24:
recusará a sobreposição. Testar em CHR descartável ou equipamento
separado sem sobreposição, com backup e console local.
Regras próprias de input/forward, tag mkm-bootstrap-<id>,
bloqueiam tráfego novo/encaminhado pelo túnel, permitem respostas
TCP 8787 do hub, impedem saída do POST de prova por outra interface.
Sem remover regras existentes, sem modificar DHCP/NAT/LAN/VLAN,
serviços, usuários, certificados ou default route.
Não é universal: RAW/mangle/política de saída, VRF, configuração
IPv6 e firewall existentes exigem revisão. Interface desabilitada
até claim confirmado; falha de prova desabilita interface.
Falhas antes disso podem deixar objetos próprios desabilitados
ou regras próprias; não remove automaticamente configuração.
Reexecução recusa objetos existentes em vez de sobrescrever.
Operador aborta reserva (cancel antes de claim; abort depois),
confirma remoção no hub, e revisa/remove somente objetos com tag
exata no equipamento local; não executar remoção global.
Token e prova aparecem no script e podem ficar no histórico
do terminal/clipboard: não compartilhar, não salvar em Git,
não armazenar script no roteador; expiração e uso único reduzem
risco, não eliminam roubo pré-claim. Token não comprova qual
equipamento físico recebeu o script.

Documentação de sintaxe consultada:
https://manual.mikrotik.com/docs/developer-guides/scripting/
https://manual.mikrotik.com/docs/cli-reference/tool/fetch/
https://manual.mikrotik.com/docs/virtual-private-networks/wireguard/
https://manual.mikrotik.com/docs/authentication-authorization-accounting/certificates/
Não testado em RouterOS físico; sintaxe e preflight precisam ser
homologados no RouterOS 7.20+ antes de copiar para cliente.

## Homologação
7 testes novos em tests/bootstrap/bootstrap.test.js:
gerador, parâmetros, claim transacional, rollback/replay,
abort, prova e autorização HTTP. Runtime ampliado aplica
001–013, cria peers pela claim, prova real pelo WireGuard com
listener separado e role restrita, rejeita outro peer mesmo
com token correto, token errado, replay da claim, aceita retry
de prova e expira peer não comprovado. Continua testando coleta
TLS, emissão e revogação anteriores. Claim chamada por serviço
no runtime (rotas por inject nos focados), não por HTTPS real
do RouterOS. Teste em Linux, não executa script RouterOS.
Runtime usa trust local em PG descartável e root em namespace,
não comprova systemd/peer auth operacional. Comando focado:
    node --test --test-concurrency=1 tests/bootstrap/bootstrap.test.js
Depois, laboratório PostgreSQL/socket isolado da etapa 5:
    bash scripts/test-wireguard-runtime.sh /tmp/mkm-runtime.XXXXXX/socket
Esperado 7/7 e 1/1. Suíte completa 339 declarações, não executada.
Nenhum novo pacote NPM. Testes não executados pelo assistente.
Nenhum deploy, migrations operacionais ou mudança na VPN legada.

## Homologação parcial e correção de encerramento — 08/12/2026

Revisão c75a070: testes focados 7/7, 575,023 ms, sem falhas
ou skips. Runtime integrado cancelado pelo timeout global de
90s (90,226s de suíte); cinco mensagens ping Destination address
required. Nenhuma asserção específica identificada pelo log,
não é homologação do runtime. Limpeza foi alcançada; não
verificada independentemente.

Revisão corretiva: listener HTTP de prova com conexões curtas,
forceCloseConnections, keep-alive de 1s, máximo uma requisição
por socket, encerramento explícito com prazo de 8s e código
não zero em falha. Runtime usa Connection: close, aguarda
encerramento de processos com prazo de 10s e falha explícita
se excedido; marcadores de fase sem segredos. Timeout global
permanece 90s. Acrescentado teste real de encerramento com
conexão HTTP incompleta. Hipótese de bloqueio no encerramento
é plausível, ainda não confirmada pelos logs originais.
Nenhuma alteração nas regras de autorização, SQL, script
RouterOS ou isolamento. Esperado 8/8 focados e 1/1 runtime.
Suíte completa passa a 340 declarações. Testes novos pendentes,
nenhuma implantação operacional.

## Segunda rodada e correção da fixture TCP — 08/12/2026

Revisão db077b5: 8/8 testes focados aprovados (659,007568 ms).
Runtime chegou a migrations 001–013, dois peers instalados,
handshakes, rejeição de prova de outro peer e token incorreto,
prova válida e retry, role restrita, encerramento normal do
listener, isolamento e vínculo. Falhou posteriormente na
inicialização do servidor HTTPS de laboratório (TLS fixture
exited), sem timeout: 27961,170428 ms de teste e 28149,661758 ms
de suíte. A limpeza foi alcançada (35s informados); não verificada
independentemente. Nenhum deploy operacional.

Causa identificada no código do laboratório: children[0] passou
a ser o processo Bootstrap Proof, não a fixture TCP anterior.
O helper stopChild aceitava o processo já encerrado com código
zero, deixando a fixture TCP ouvindo na porta 8443. O conflito
de porta EADDRINUSE é a explicação provável para o erro TLS
observado (stderr original não foi exibido). Reprodução local
mínima com processos Node e porta efêmera confirmou colisão
ao encerrar o processo incorreto e reutilização da porta após
encerrar o servidor correto; não foi execução do runtime real.

Correção: referência explícita tcpFixture, encerramento do
processo correto, rejeição de saída prematura no stopChild,
diagnóstico sanitizado de saída do HTTPS e marcadores adicionais.
Nenhuma alteração em código operacional, SQL ou certificados.
Não repetir os oito testes focados já aprovados, pois seus
arquivos não foram alterados; repetir apenas o runtime isolado
com banco descartável novo. Timeout global de 90s preservado.
Homologação integral ainda pendente.

## Homologação final do laboratório — 08/12/2026

Revisão d98fb89, executada pelo desenvolvedor na VPS em worktree
descartável, PostgreSQL 16 sem rede em Docker, socket Unix e
namespaces isolados. Runtime 1/1 aprovado, zero falhas,
cancelamentos ou skips; 28825,224208 ms de teste e 28985,018616 ms
de suíte. Os oito testes focados haviam passado em db077b5
(659,007568 ms); a revisão d98fb89 alterou apenas o runtime e a
documentação, portanto não foram repetidos. Resultado acumulado
da etapa: 9/9 testes distintos aprovados. A suíte integral de
340 declarações não foi executada nesta rodada.

Marcadores confirmaram migrations 001–013, claim e dois peers,
handshakes, rejeição de outro peer e token incorreto, prova e
retry, role restrita, encerramento do listener, encerramento
da fixture TCP correta, isolamento e vínculo, inicialização
HTTPS, TLS/coleta/revogação e recuperação/expiração. O teste
completo passou após as duas correções documentadas acima.
Quatro mensagens ping Destination address required apareceram
antes da confirmação de conectividade; compatíveis com aprendizado
inicial do endpoint, sem atribuição individual comprovada.
Aviso npm de scripts argon2 sem falha, autenticação real da API
não testada. Rotina de limpeza alcançada, 35s informados;
limpeza e saúde operacional não verificadas independentemente.

Etapa 6A homologada no escopo do backend e laboratório Linux.
Gerador avaliado por testes de conteúdo, não executado no RouterOS.
Claim via serviço no runtime e rotas via inject, não HTTPS público
real. Sem implantação operacional, sem validação efetiva systemd,
peer auth da conta Linux, RouterOS físico ou ativação completa.
Próximo incremento 6B: entrega autenticada de CSR/certificado
após prova WireGuard, configuração REST restrita, credenciais
protegidas, confirmação de instalação, preservação da configuração
e preparação para verificação TLS/REST e ativação definitiva.
Não executar o script no LAB-MIKROTIK atual com prefixo sobreposto.
