# WireGuard Agent — etapa 2 (08/12/2026)

Base homologada: c233bad (fundação 009). Esta etapa prepara a
reconciliação real do kernel Linux em ambiente isolado. Não instala
serviço systemd, não modifica o hub existente e não publica endpoints.

## Arquitetura e limites

API sem privilégios -> reserva/key_received -> pedido interno explícito
changeDesired -> PostgreSQL (estado desejado e claim durável)
-> agente de execução única -> wg show/set em interface dedicada
-> verificação do kernel -> estado observado no banco.

Migration 010 acrescenta provisioning_wireguard_peers, 1:1 com reserva,
FK RESTRICT e registro de intenção antes de alteração externa.
Estados desejados present/absent; observados pending/installed/absent/
conflict/blocked/error, com horário e código sanitizado. installed
significa configuração do peer verificada, NÃO handshake, TLS, REST,
alcance ou isolamento de rede. A reserva continua key_received e
o IP não é reciclado após revogação nesta fase.

changeDesired é contrato interno, não endpoint nem autorização por si
só; valida IDs e exige key_received. Criação explícita por operador
futuro autorizado, repetição não cria novo registro; revogação
monotônica depois de existir registro. Auditoria transacional para
pedido e revogação. Não altera a etapa 1 nem cria equipment/settings.

Adapter usa execFile /usr/bin/wg, sem shell, ambiente restrito,
timeout 5s, saída limitada. Somente show <interface> public-key,
show <interface> allowed-ips, set peer <key> allowed-ips IP/32 e
set peer <key> remove. Não consulta dump/private-key nem muda
rotas, firewall, IP da interface, porta ou chave do hub.
Nome deve iniciar mkm- e caber em 15 caracteres; chave pública do
hub deve corresponder à identidade configurada. Endereços .4–.254.
Recusa chave do hub, chave de peer preexistente não reivindicada,
prefixos IPv4 sobrepostos inclusive /0, alteração de AllowedIPs
e respostas inválidas. IPv6 é analisado mas não alocado.

Claim persistida antes de instalar: após falha entre wg set e
gravação do estado, próximo ciclo verifica peer exato e não duplica.
Após reinicialização/recriação da interface com mesma chave do hub,
o estado desejado permite reinstalar os peers ausentes. Isto não
persiste a interface nem garante boot automático; não usa wg-quick
save nem reescreve arquivo com chaves privadas. Revogação remove
somente peer reivindicado com AllowedIPs exatamente IP/32; terceiros
são preservados. Pool desabilitado bloqueia novas instalações mas
não revoga automaticamente peer já instalado.

## Execução e privilégios

Agente desabilitado por padrão (WIREGUARD_AGENT_ENABLED=1 para habilitar).
Runner scripts/wireguard-agent.js executa um ciclo e encerra,
com contagens por estado; conflitos/erros individuais ficam no banco.
Lock PostgreSQL 704007 em sessão dedicada, destruída ao concluir.
Na implantação futura, um único escritor local com flock obrigatório
para proteger contra concorrência inclusive perda do lock DB; não
executar runner diretamente em produção. Ainda não existe instalação
systemd ou role SQL restrita. Planejar conta separada, código e env
protegidos contra escrita por usuários não privilegiados, somente
CAP_NET_ADMIN (capacidade é ampla no namespace, não limitada a uma
interface) e acesso DB limitado às consultas/atualizações necessárias.
Interface dedicada, chave fixada e prefixo de nome são guardas lógicas,
não sandbox. Nenhum root/sudo para a API.

Limite de segurança: wg não fornece transação atômica com o PostgreSQL.
Não permitir alterações manuais concorrentes dos peers/IPs gerenciados.
Lock local + lock DB + intenção persistente + verificação reduzem
riscos, não substituem exclusividade administrativa. Revogação que
chega durante comando pode exigir o ciclo seguinte. Não habilitar
em interface operacional antes de firewall de isolamento, rotas,
persistência de interface, conta restrita, reconciliação programada
e testes de falhas. Ainda não há prova de posse da chave, bootstrap
público, certificados, handshake nem gateway; o agente não atende
requisições externas.

## Homologação

Testes esperados: oito unitários, um PostgreSQL real e um WireGuard
real (dez novos). Os dois últimos são opt-in. Use a worktree
descartável e container PostgreSQL 16 da etapa anterior, variável
PROVISIONING_TEST_DATABASE_URL somente de laboratório.

    node --test --test-concurrency=1 tests/wireguard/*.test.js

Com a URL descartável configurada, nove devem passar, um skip
(namespace). Execute teste kernel separadamente, como root apenas
no laboratório:

    unshare --net -- env WIREGUARD_TEST_NETNS=1 node --test tests/wireguard/wireguardKernel.test.js

Requer /usr/sbin/ip, /usr/bin/wg e suporte WireGuard no kernel.
O teste exige namespace diferente do PID 1 e somente loopback
antes de criar mkm-lab. Gera chaves descartáveis, verifica conflito,
instalação, recriação da interface, remoção, preservação de terceiro
e limpa a chave temporária. Não estabelece túnel com o MikroTik.
Não use WIREGUARD_TEST_NETNS=1 no namespace operacional.
Se unshare estiver indisponível, não execute sem isolamento.

Nenhum teste novo executado pelo assistente: clone GitHub falhou
por DNS no container e wg/psql não estão instalados. Resultados
esperados, não homologação confirmada.

## Próxima etapa

Homologar testes. Em seguida, preparar o serviço supervisionado
com acesso mínimo, namespace/hub dedicado e política de isolamento,
e o fluxo de ativação HTTPS/CSR com prova de posse. Não executar
migration 010 na produção nesta rodada.

## Homologação observada — 08/12/2026 (BRT)

Revisão b4c3c5c executada pelo desenvolvedor em worktree descartável
na VPS Ubuntu. PostgreSQL 16 descartável em Docker, limite 0,5 vCPU,
384 MiB de RAM, porta dinâmica em localhost. Suíte sequencial com
PROVISIONING_TEST_DATABASE_URL de laboratório; integração 008 e
teste de kernel inicialmente desabilitados. Teste de kernel executado
separadamente com unshare --net e WIREGUARD_TEST_NETNS=1.

| Indicador | Suíte API | Kernel isolado |
|---|---:|---:|
| Testes | 318 | 1 |
| Aprovados | 316 | 1 |
| Falhas | 0 | 0 |
| Cancelados | 0 | 0 |
| Ignorados | 2 | 0 |
| Duração (ms) | 8737,156958 | 314,406078 |

Total de 317 testes distintos aprovados nesta rodada, dos 318
existentes. O único não executado foi o teste de integração de
armazenamento 008, já homologado em rodada anterior; o segundo skip
da suíte foi executado e aprovado no namespace separado.
Os dez novos testes passaram: oito unitários, integração PostgreSQL
(524,717504 ms) e integração kernel (202,424478 ms).
A migration 009 também passou novamente (493,452474 ms).

PostgreSQL: migrations 001–010, persistência da intenção, exclusão
mútua de agentes, revogação e restauração com adapter simulado.
Kernel: interface mkm-lab real e chaves descartáveis, bloqueio de
prefixo conflitante, instalação de peer /32, recriação da interface
com a mesma identidade e restauração do peer, revogação preservando
terceiro. Este teste usa repositório simulado, não estabelece
handshake com cliente e não é uma integração ponta a ponta
PostgreSQL–runner–kernel. A recriação da interface não equivale
a reiniciar a VPS.

O npm repetiu aviso de scripts de instalação argon2; sem falha na
suíte, não comprova autenticação real. A rotina de limpeza foi
alcançada. Não houve verificação independente dos recursos removidos
ou saúde operacional posterior. Fonte: logs do desenvolvedor, sem
execução independente pelo assistente.

Núcleo do WireGuard Agent homologado no escopo acima. Próximo marco:
serviço supervisionado com conta/role restrita, flock, hub persistente,
isolamento de tráfego e teste integrado do runner. Não habilitar
o agente nem migrations 009/010 no ambiente operacional ainda.
Bootstrap, handshake, TLS, RouterOS, gateway e revogação completa
permanecem pendentes.
