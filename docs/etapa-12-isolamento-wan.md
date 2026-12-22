# Etapa 12.2.3 — isolamento de sondagens WAN

Status: viabilidade CLI e REST demonstrada em hardware real em 15/12/2026 BRT; matriz completa de isolamento e failover pendente. Não habilita pathVerified.

## Referências
- https://help.mikrotik.com/docs/spaces/ROS/pages/8323183/Ping
- https://help.mikrotik.com/docs/spaces/ROS/pages/8323088/Packet%20Sniffer
- https://help.mikrotik.com/docs/spaces/ROS/pages/59965508/Policy%2BRouting

O cliente REST atual envia interface, src-address, count=3, interval=300ms para cada um dos destinos 8.8.8.8 e 1.1.1.1. Esses argumentos não constituem prova independente de isolamento.

## Pré-condições
RouterOS 7.22.2 (ou versão explicitamente registrada), duas WANs independentes com endereços IPv4 conhecidos, acesso administrativo local pela LAN, dispositivo dedicado de laboratório, possibilidade de interromper internet a montante mantendo Ethernet UP. Não alterar equipamento de cliente, hub, rotas, firewall, TLS ou credenciais operacionais. Verificar ausência de captura concorrente. Não executar export completo nem compartilhar segredos.

Inventário inicial read-only: /interface print; /ip address print; /ip route print detail where dst-address=0.0.0.0/0; /routing table print; /routing rule print; /ip firewall mangle print count-only where action=mark-routing. Identificar interfaces lógicas e físicas e possíveis políticas. Endereços públicos podem ser mascarados mantendo consistência da evidência.

## Experimento
1. Em terminal local separado, /tool/sniffer/quick ip-protocol=icmp (preferir filtro de destinos quando disponível); capturar as duas saídas, parar com Ctrl-C. Se a carga ou alteração de fast-path for relevante, usar captura externa nas duas redes. Não ampliar privilégios do usuário REST.
2. Em segundo terminal, executar /ping address=8.8.8.8 interface=<WAN> src-address=<IPv4> count=3 interval=300ms e repetir para 1.1.1.1, em uma WAN por vez. Registrar interface, direção e destinos; correlacionar cada lote; evitar tráfego concorrente aos mesmos destinos.
3. Repetir nos cenários abaixo. Interromper apenas o acesso upstream de uma WAN de laboratório, mantendo link físico UP quando possível. Restaurar antes de inverter. Não desconectar a única via administrativa. Se não houver duas WANs independentes, montar laboratório antes de testar.
4. Repetir via cliente REST real com os mesmos parâmetros em ambiente isolado; correlacionar captura com requisições. CLI é pré-teste, não homologação REST.
5. Repetir após mudança de rota default, registrar estado antes/depois. Capturas devem demonstrar que uma tentativa atribuída à WAN afetada não foi transmitida pela alternativa. Ausência de pacotes por si só não comprova isolamento; exigir controles positivos por ambas as WANs e observabilidade confiável.
6. Restaurar links e verificar conectividade e estado inicial; nenhum dado de captura bruto precisa ser enviado para GitHub.

| Cenário | WAN1 | WAN2 | Resultado esperado |
|---|---|---|---|
| A | Internet OK | Internet OK | cada sonda sai exclusivamente pela interface correspondente |
| B | UP sem internet | Internet OK | WAN1 sem respostas ou erro explícito, nunca escape; WAN2 responde |
| C | Internet OK | UP sem internet | inverso de B |
| D | restaurada | restaurada | ambas respondem pelo caminho correto |
| E | caminho ambíguo ou política não suportada | qualquer | unknown, sem alerta de internet/failover |

Registrar resultados CLI e REST separadamente, versão, perfil de rotas, interfaces, contagens e evidência de captura. Erro REST não equivale a perda de internet. Um resultado positivo vale apenas para o perfil testado; mudanças de configuração invalidam inferências. Para produção será necessário mecanismo de validação por perfil/equipamento e invalidação; não promover flag global com base em um único teste. Caso escape ocorra, avaliar tabela dedicada sem fallback e regras existentes em laboratório, sem aplicar mudanças automáticas no cliente.

## Evidência física — 15/12/2026

LAB-MIKROTIK: hEX lite; RouterOS 7.22.2 conforme histórico de laboratório (versão não reconfirmada nesta rodada). Vivo em ether1, DHCP 192.168.15.200/24, gateway 192.168.15.1, distância 1. Claro via tethering USB de celular, notebook Linux Mint com policy routing e NAT restritos ao USB, VLAN 250 sobre bridge-LAN e ether5; gateway 10.42.250.1, roteador 10.42.250.2, distância 2. A LAN administrativa sem tag foi preservada. WireGuard operacional não modificado.

Antes das regras dedicadas, a WAN secundária respondeu ao gateway local, mas não aos destinos públicos; captura Linux não mostrou pacotes durante a tentativa. Ping direto do notebook pelo USB obteve 3/3. O argumento CLI routing-table foi rejeitado pelo equipamento. Não deve ser acrescentado ao cliente REST com base nesse experimento.

A solução experimental utiliza duas tabelas FIB dedicadas, cada qual com default para seu gateway resolvido em main e blackhole de distância 254; quatro regras lookup-only-in-table por origem /32 e destino /32 para os dois alvos. O formato original de ping (interface, src-address, count, interval) foi preservado. Regras por endereço de origem podem atingir outros fluxos para esses mesmos destinos; endereços DHCP precisam de revalidação. Não instalar automaticamente em equipamentos de clientes.

| Cenário executado | Vivo | Claro | Evidência e limitação |
|---|---|---|---|
| A ambas operacionais | 6/6 | 6/6 | RTT médio por alvo Vivo 7,225 e 5,007 ms; Claro 46,852 e 161,992 ms; sem captura completa |
| B dados móveis Claro desligados | 6/6 | 0/3 para 8.8.8.8 | gateway móvel retornou network unreachable e timeout; segundo alvo não executado por erro de digitação |
| C ether1 desconectada | 0/6, erros locais truncados | 3/3 para 8.8.8.8 | RTT 49,605 ms; segundo alvo sem resultado apresentado; falha física, não falha upstream com interface UP |
| D restauração | relatada | relatada | sem saída completa |

A numeração B/C acima segue a execução efetiva, invertida em relação à matriz planejada. Capturas mostram ether1 e VLAN 250, incluindo observações duplicadas do mesmo quadro em bridge-LAN/ether5/interface VLAN; a saída fornecida não inclui IPs ICMP e não permite correlação inequívoca de todos os lotes. Não confundir erro local de ping com perda de pacotes confirmada. A troca de operadora observada no Ookla do notebook não prova failover do roteador, pois o notebook tem outras rotas default diretas. A causa da desconexão/reconexão observada não foi comprovada.

Conclusão: viabilidade das sondagens CLI por WAN demonstrada, com evidência parcial de não escape. Pendentes: matriz completa e captura correlacionada por alvo/origem, confirmação de rota main durante falha/restauração, teste de falha upstream Vivo com interface UP, execução pelo cliente REST real e verificação contínua de políticas (incluindo mudanças de DHCP, regras, Mangle e rotas). Nenhuma alteração de código operacional, nenhum pathVerified habilitado.

## Evidência REST — 15/12/2026 BRT (16/12 UTC)

Processo temporário na VPS executado sob identidade Linux do worker mikrotik-monitor.service, módulos do runtime principal instalado, ambiente do worker, PostgreSQL mikrotik_manager, equipamento 4 LAB-MIKROTIK (10.11.0.4), credenciais obtidas por getMonitoringCredentials, transporte isolated, validação TLS existente, lock por equipamento, probeLink com parallel=false. Não executou collectLinks nem gravou métricas. Não reproduziu integralmente o sandbox systemd. Evidência: saídas de terminal fornecidas pelo desenvolvedor.

| UTC (16/12) | Vivo | Claro | Observação |
|---|---|---|---|
| 01:43:26 | online, 6/6, 5,478 ms | unknown: endereço ausente ou ambíguo | VLAN possivelmente revertida após desconexão em Safe Mode; causa não verificada diretamente |
| 01:48:50–53 | online, 6/6, 5,068 ms | offline diagnóstico, 0/6, 100%, RTT null | VLAN restaurada; CLI retornava host unreachable do gateway Linux |
| 01:52:37–40 | online, 6/6, 5,309 ms | online, 6/6, 40,450 ms | Após restaurar rotas da tabela 250 no notebook |

Na última rodada, ambas as sondagens por WAN foram válidas: Vivo 8.8.8.8 5,911 ms e 1.1.1.1 4,708 ms; Claro 43,203 ms e 37,697 ms, respectivamente. Cada alvo recebeu 3/3. Identidade REST LAB-MIKROTIK confirmada. O status success de cada alvo indica resposta REST interpretável, não sucesso de conectividade.

A inspeção Linux confirmou tabela 250 contendo somente unreachable default metric 32767, embora tethering USB respondesse 3/3 diretamente. A rota conectada e a default via USB foram restauradas; a proteção unreachable permaneceu. Causa provável: recriação/reconexão do USB. Contadores históricos de encaminhamento 1663 saída e 1623 retorno, 376 correspondências NAT; não equivalem a contagem de sondagens nem prova isolada por alvo. A falha de encaminhamento do laboratório foi diagnosticada e não atribuída à operadora.

Conclusão atualizada: cliente REST e parser reais demonstrados para ambos os links em operação normal, bem como retorno diagnóstico de perda total da WAN secundária por falha local. Permanecem pendentes captura correlacionada de sondagens REST, matriz controlada de falhas e recuperação, prova da rota main, falha upstream Vivo com interface UP e verificação contínua das políticas. Não houve teste automatizado adicional, alteração operacional, migration ou habilitação de pathVerified.

## Primeira regressão agrupada da Etapa 12

Revisão efetivamente ensaiada: 4d36ab3b1557bd962856dc93e97cb62f27ee986c, branch feature/stage-12-notifications. Clone descartável na VPS, sem .env, Node v26.13.1, npm 11.20.0. Suíte npm test: 637 testes, 629 aprovados, zero falhas, oito opt-in ignorados, 35,529 s. npm ci instalou 103 pacotes; aviso de install-script de argon2, sem falha na suíte. Não foi necessário atualizar npm.

Ensaio deploy/stable/test-primary-database-security.sh concluído em PostgreSQL descartável, sem rede externa. Migrations 001–040 aplicadas no contexto de ensaio; 039 e 040 sob proprietário isolado. Testes SQL verificaram ACLs, bloqueio de path_verified=true, consistência de rota, restrições e unicidade de transições. Marcadores observados MKM_WAN_SCHEMA_ACL_OK, MKM_PRIMARY_PEER_ISOLATION_OK, MKM_STAGE_11_DATABASE_SECURITY_OK e MKM_STAGE12_REGRESSION_OK. Serviços mikrotik-api e mikrotik-monitor retornaram active. Tempo total relatado 1m24s.

Esta homologação cobre regressão automatizada e esquema/ACL, não comprova coleta opt-in com RouterOS real, nem persistência automática do scheduler contra PostgreSQL real ou isolamento de tráfego durante falhas. O repositório de transições permanece desconectado do scheduler; não há publicação de novos incidentes. MONITORING_WAN_DIAGNOSTICS permanece desativado por padrão; pathVerified permanece falso. Nenhuma implantação ou migration operacional realizada. Próximos passos: testes integrados do scheduler, evidência real das políticas e matriz de falhas, contrato de incidentes/transições e homologação agrupada.

## Segunda regressão agrupada — Central de Incidentes WAN

Revisão ensaiada: 289c14608df793732978015260174da4d452f8cd. Reutilizado clone temporário da VPS, atualizado por fast-forward, sem .env. npm test: 658 testes, 650 aprovados, zero falhas, oito opt-in ignorados, 34,730 s. Marcador MKM_WAN_INCIDENT_REGRESSION_OK e ambos os serviços operacionais active. Os 21 casos adicionais cobrem projeção/publicação de incidentes, rollback simulado e reconciliação após lacunas. Não houve nova execução SQL nem integração real do publicador com o PostgreSQL nesta rodada. A prova de isolamento WAN continua pendente; nenhum alerta WAN novo foi ativado. Próximo ensaio: consulta REST real somente leitura, usando o equipamento LAB-MIKROTIK e o transporte existente, antes de provocar falhas.

## Leitura REST real — 22/12/2026

Revisão d98ea652f1c5eec260dcfcdcadfd44dd63d396a2, script deploy/stable/test-wan-readonly.py. Identidade LAB-MIKROTIK confirmada, readErrors=0, ambos os serviços operacionais active. Endereços ether1 192.168.15.200/24 e vlan250-claro 10.42.250.2/24. Onze rotas, todas com tabela explícita; nenhuma rota não-default nas tabelas dedicadas. Main: Vivo ativa distância 1, Claro distância 2 sem atributo active. Cada tabela dedicada contém unicast ativa distância 1 e blackhole distância 254; quatro regras lookup-only-in-table exatas para os dois alvos e fontes; Mangle vazio.

A resposta real difere das fixtures estritas: active ausente nas defaults não selecionadas, disabled/ecmp ausentes nas defaults apresentadas, blackhole presente com string vazia nas rotas de descarte, type ausente, fib string vazia, disabled/dynamic ausentes em regras. Não interpretar genericamente ausência ou string vazia como false. Confirmar semântica por endpoint e versão antes de ajustar normalização; ausência não comprova escopo. Os validadores atuais devem continuar inconclusivos neste formato.

Sondagens: Vivo 6/6, perda 0%, 6,759 ms às 17:41:43.889Z; Claro 0/6, perda 100%, latência nula às 17:41:47.284Z. Não atribuir falha à operadora sem verificar encaminhamento Linux/tethering. Ainda não é baseline com ambos online. Próximo passo: restaurar/verificar caminho do notebook, repetir leitura e sondagens; não provocar falha Vivo antes da baseline positiva. pathVerified=false, sem alteração de runtime ou migration.

## Baseline positivo com ambas as WANs — 22/12/2026

Após reconectar o tethering USB Claro, o notebook Linux Mint passou a ter interface enx5e11e379884b, endereço 192.168.200.158/24, gateway 192.168.200.156. A tabela 250 e a regra de prioridade 12500 não existiam. O laboratório restaurou interface mkm-wan250 na Ethernet enx00e04c78004f, IPv4 10.42.250.1/24, rotas na tabela 250, regra iif mkm-wan250, firewall nft ip mkm_wan_lab, NAT e ip_forward. Ping local Claro: 3/3, latência média 47,343 ms. Rota de encaminhamento: 8.8.8.8 from 10.42.250.2 via 192.168.200.156 dev enx5e11e379884b table 250. Retorno MKM_CLARO_LAB_RESTORED.

Nova leitura real na VPS com deploy/stable/test-wan-readonly.py na revisão d98ea652f1c5eec260dcfcdcadfd44dd63d396a2: identidade LAB-MIKROTIK; endereços ether1 192.168.15.200/24 e vlan250-claro 10.42.250.2/24; 11 rotas, seis defaults, quatro routing rules, Mangle vazio. Vivo (ether1) 6/6, perda 0%, latência média 6,462 ms, coletado em 2026-12-22T17:58:49.242Z. Claro (vlan250-claro) 6/6, perda 0%, latência média 112,632 ms, coletado em 2026-12-22T17:58:52.251Z. readErrors=0, pathVerified=false; mikrotik-api e mikrotik-monitor active. A rota default main Vivo está marcada active=true, a Claro main distância 2 não apresenta active.

**Cenário A (ambas WANs respondendo) demonstrado com REST real.** Falha anterior da Claro tinha como causa compatível a perda do encaminhamento temporário no Linux Mint, sem evidência de indisponibilidade da operadora; não foi feita prova de causa-raiz exclusiva. Não foi demonstrado isolamento contra fallback, nem fluxo encaminhado e capturado por destino. Não elevar pathVerified; não ativar incidentes. Próxima sequência segura: cenário B, interromper apenas dados da Claro e repetir leitura REST com Vivo intacta; restaurar Claro e confirmar 6/6 antes de preparar um cenário C com controle presencial e preservação do acesso ao MikroTik.

## Cenário B e tentativa de D — 22/12/2026

Após baseline real Vivo e Claro 6/6, o operador desativou somente dados móveis da Claro, mantendo acesso REST à LAB-MIKROTIK. A leitura retornou readErrors=0; Vivo ether1 6/6, 0% de perda, latência média 5,537 ms (2026-12-22T18:07:06.807Z), Claro vlan250-claro 0/6, perda 100%, latência indisponível (2026-12-22T18:07:10.178Z). Rotas main e dedicadas, tabelas e quatro routing rules permaneceram visíveis e sem alteração aparente; Mangle vazio. Cenário B teve comportamento esperado, evidência favorável contra fallback via Vivo, ainda sem captura correlacionada de pacotes.

Após religar dados móveis da Claro, uma leitura imediata ainda retornou Claro 0/6, Vivo 6/6 (latência Vivo 5,141 ms), readErrors=0, consultada em 2026-12-22T18:07:35.865Z. Portanto cenário D **não homologado**. Hipóteses: reinicialização da interface/gateway USB pelo Android, perda das rotas da tabela 250, encaminhamento Linux transitório ou ausência momentânea de internet móvel; não inferir causa definitiva. Necessária inspeção curta no Linux Mint, evitando mudanças no MikroTik, e nova leitura após restaurar a Claro. pathVerified permanece false; não iniciar cenário C (queda Vivo) até recuperar baseline de duas WANs e controles de segurança.

## Cenário D confirmado após reposição da tabela 250 — 22/12/2026

Inspeção Linux Mint posterior à tentativa de recuperação: a interface USB Claro `enx5e11e379884b` mantinha 192.168.200.158/24, gateway 192.168.200.156 e ping direto 3/3, mas a tabela 250 continha apenas `unreachable default metric 32767`. A consulta `ip route get 8.8.8.8 from 10.42.250.2 iif mkm-wan250` retornou `No route to host`. O laboratório restaurou as duas rotas da tabela 250, preservando a rota `unreachable` de segurança; o encaminhamento voltou a apontar para `via 192.168.200.156 dev enx5e11e379884b table 250`.

Sondagem REST real subsequente na VPS (sem alterações RouterOS): identidade LAB-MIKROTIK; Vivo ether1 6/6, perda 0%, RTT médio 5,122 ms às 2026-12-22T18:11:27.876Z; Claro vlan250-claro 6/6, perda 0%, RTT médio 118,164 ms às 2026-12-22T18:11:30.857Z; readErrors=0, pathVerified=false. **Cenário D de recuperação observado e aprovado** após restaurar encaminhamento no Linux Mint. Evidência consistente com perda de rotas da interface após reconexão do tethering, não com indisponibilidade persistente da Claro.

Cenários A, B e D têm resultados de sondagens esperados. **Não declarar isolamento fim a fim homologado** sem captura de pacotes correlacionados e cenário C. Para o cenário C, preservar rollback físico local: retirar somente o cabo de Vivo da interface ether1 do LAB-MIKROTIK, nunca alterar a configuração RouterOS remotamente. A VPN/REST pode cair temporariamente se dependente da Vivo; reconectar o cabo para recuperação antes de prosseguir. Não habilitar pathVerified nem o escritor operacional de incidentes.

## Cenário C (Vivo fisicamente desconectada) — evidência REST inconclusiva em 22/12/2026

Com a ether1 (Vivo) desconectada e Claro previamente 6/6, o operador executou `deploy/stable/test-wan-readonly.py` na VPS. A tentativa retornou `MKM_WAN_READONLY_FAILED CONNECTION_ERROR` antes da identificação do roteador. Isso indica falha de acesso TCP ao REST via transporte de monitoramento, **não** uma medição de perda de pacotes nas WANs. A conexão depende do caminho administrativo WireGuard e pode ter ficado indisponível ou precisado de mais tempo para restabelecer via Claro. Não inferir `0/6` na Vivo, `6/6` na Claro nem troca de rota main. A duração da desconexão não foi medida com precisão nesta saída.

Após reconectar a ether1, a identificação REST LAB-MIKROTIK e a leitura das rotas voltaram a funcionar: rota default main Vivo com `active=true`, rota Claro com distância 2, políticas dedicadas ainda presentes. A saída enviada pelo operador foi truncada durante o primeiro `PROBE`; não atribuir pontuação a sondagens pós-recuperação sem evidência. Não houve alteração de código nem configuração operacional.

Próximo passo ANTES de repetir a queda Vivo: garantir acesso administrativo independente da Vivo e da VPN (por exemplo WinBox local por MAC/LAN no notebook conectado à LAN sem tag do LAB-MIKROTIK); testar esse acesso com ambas WANs ligadas. Durante a falha, consultar por esse canal a tabela main, interface WG e sondagens locais, correlacionando com captura em VLAN 250 e USB Claro. Em separado investigar roaming/alcance WireGuard sobre Claro e tempos de reconexão. Nunca promover `pathVerified` a true nem publicar alertas por causa de `CONNECTION_ERROR`.

## Evidência local do cenário C — WinBox por MAC, 22/12/2026

O operador apresentou captura do WinBox conectado como `admin@6C:3B:6B:31:56:3A (LAB-MIKROTIK)`, acessível pela LAN local, enquanto executava a avaliação de falha da Vivo. Na janela IP > Routes, o default `0.0.0.0/0` da tabela `main` via `10.42.250.1`, distância 2, exibia flags `AS` (ativo, estático); não havia default Vivo ativo na lista visível. Na tabela dedicada `mkm-probe-claro`, o default via `10.42.250.1` também aparecia ativo; a tabela de sondagem Vivo exibia rota inativa para `192.168.15.1`.

No terminal RouterOS, `/ping address=8.8.8.8 interface=vlan250-claro src-address=10.42.250.2 count=3` retornou 3/3, perda 0%, RTT médio 56,585 ms. Para `1.1.1.1`, a mesma origem/interface retornou 3/3, perda 0%, RTT médio 186,254 ms. A barra inferior do WinBox indicava RouterOS 7.22.2. A captura comprova observação local de rota principal via Claro e conectividade das duas sondagens com Vivo desconectada, e disponibilidade do acesso administrativo MAC/LAN. Não é captura de pacotes camada 2/3 por interface física; os fluxos REST/WireGuard via VPS permaneceram não observáveis durante a falha conforme saída anterior.

**Cenário C validado quanto à comutação da default main e conectividade CLI da Claro**, mas isolamento de tráfego por captura correlacionada e continuidade WireGuard/REST sob falha Vivo seguem pendentes. Recolocar cabo Vivo e confirmar failback main e retorno do acesso REST/VPN; não habilitar `pathVerified` nem os alertas em produção.

## Recuperação da Vivo e do canal REST — 22/12/2026

Após reconectar fisicamente a ether1, o operador informou que a Vivo aparentemente reassumiu imediatamente. A leitura `deploy/stable/test-wan-readonly.py` na VPS identificou `LAB-MIKROTIK`, comprovando que o canal REST voltou a ficar acessível; a sondagem Vivo (ether1, 192.168.15.200) retornou 6/6, perda 0%, RTT médio 5,600 ms em 2026-12-22T19:02:13.162Z. A sondagem Claro (vlan250-claro, 10.42.250.2) retornou 6/6, perda 0%, RTT médio 122,444 ms em 2026-12-22T19:02:16.211Z. `readErrors=0` e `pathVerified=false`.

O cenário de **recuperação dos dois links e do acesso REST foi confirmado**. O retorno da default `main` para a Vivo é coerente com a preferência por distância 1, mas **não foi registrado nesta última saída** (filtro exibiu apenas identidade e sondagens); observação de failback main ainda exige leitura específica de rotas ou confirmação visual WinBox. A continuidade do acesso WireGuard/REST durante a falha Vivo não foi demonstrada, pois o REST falhou com `CONNECTION_ERROR` na interrupção. Também não há captura correlacionada comprovando isolamento por interface física; manter `pathVerified=false` e sem habilitar as notificações operacionais. Não é necessário repetir ensaios de queda físicos sem infraestrutura de gerenciamento independente e registro local.

## Adaptação conservadora do parser RouterOS 7.22.2 e diagnóstico WG — 22/12/2026

A captura REST de 22/12 apresenta flags sem valor (`fib:""` e `blackhole:""`) e omissões dos indicadores desmarcados (`active`, `disabled`, `ecmp`, `dynamic`). A documentação oficial RouterOS API/REST explica a semântica de atributos ausentes e strings; registro comunitário específico do RouterOS 7.22.1 confirma a representação `blackhole:""` quando marcado. Referências: https://manual.mikrotik.com/docs/developer-guides/api/ ; https://manual.mikrotik.com/docs/developer-guides/rest-api/ ; https://forum.mikrotik.com/t/rest-api-unset-blackhole-check-from-ip-route/269871 .

Foi acrescentado `wanRestFlags.js` com perfil explícito e limitado `routeros_7_22_2_lab`. Somente nesse perfil: presença da flag com string vazia significa verdadeiro; flag ausente significa falso. Respostas inesperadas permanecem desconhecidas. No contrato padrão, sem perfil especial, os campos continuam exigindo evidência explícita; nenhuma regra foi generalizada para qualquer versão RouterOS. O suporte foi aplicado ao interpretador de default main e ao normalizador de tabelas/regras/rotas WAN. Módulos existentes NÃO passam esse perfil automaticamente, e os resultados de sondagens continuam `pathVerified=false`; candidatos de esquema não demonstram isolamento real. Novos testes `wanRouterOs722.test.js` incluem o formato REST observado, main Vivo/Claro, proteção contra ECMP/flags inválidas, regras extras, FIB ausente, rotas inesperadas e falta de atestação externa. A regressão deve ser executada antes da homologação desta alteração.

O script de ensaio read-only `deploy/stable/test-wan-readonly.py` agora pode registrar `WIREGUARD_MANAGEMENT`: quantidade de peers `wg-mkm`, disabled, idade do handshake, keepalive e contadores rx/tx, além de indicar a presença de endpoint sem revelar endereços, chaves, preshared keys ou senhas. Não modifica o RouterOS nem o runtime; consulta apenas com a mesma identidade do worker, via canal isolado. Esse snapshot permite estabelecer uma linha-base e comparar observações futuras, mas **não explica sozinho** `CONNECTION_ERROR` durante a queda da Vivo: erro TCP é compatível com rota administrativa, NAT, UDP WireGuard, handshakes atrasados ou falha no transporte. Para investigação futura, registrar simultaneamente, pelo WinBox por MAC local, a rota main ativa, estado/contadores do peer wg-mkm e conectividade via Claro; na VPS registrar acesso REST. Evitar imprimir chaves ou endereços de endpoint em logs compartilhados. Não repetir queda física até agendar ensaio controlado com captura correlacionada e acesso LAN independente.

Tudo permanece na branch experimental, sem ativação de escritores WAN ou migrations em produção. `MONITORING_WAN_DIAGNOSTICS` permanece opt-in desligado por padrão.

## Regresso de testes REST/flags e linha-base WireGuard — 22/12/2026

Na VPS, o checkout descartável `/opt/mkm-etapa12-regression.Z0GNfM` foi atualizado por fast-forward até a revisão `0bdbaaa191f81a7e03a018542edfd54ba9b12b8a` da branch `feature/stage-12-notifications`. A suíte `npm test` concluiu em 36.847 ms: 672 testes totais, 664 aprovados, zero falhas, oito opt-in ignorados. Comparada com a regressão de 650 aprovados, são 14 testes aprovados adicionais. Marcador `MKM_STAGE12_WAN_REGRESSION_OK`; serviços `mikrotik-api.service` e `mikrotik-monitor.service` ativos. Não houve publicação, deploy ou habilitação de diagnostics no runtime operacional.

O diagnóstico REST somente leitura identificou `LAB-MIKROTIK`, `WIREGUARD_MANAGEMENT` com um peer `wg-mkm`, `disabled=false`, `last-handshake=1m44s`, `persistent-keepalive=25s`, contadores RX 134511188 bytes e TX 197338328 bytes e indicadores booleanos de endpoint configurado e endpoint atual conhecido. Nenhuma chave nem endereço de endpoint foi exposto. Handshake de 104 segundos, por si só, não implica indisponibilidade; a coleta bem-sucedida só atesta acesso no momento da leitura, não continuidade durante falha Vivo.

Sondagens REST: Vivo (ether1, 192.168.15.200) 6/6, perda 0%, RTT 4,834 ms, observado em 2026-12-22T19:10:37.856Z; Claro (vlan250-claro, 10.42.250.2) 6/6, perda 0%, RTT 111,136 ms em 2026-12-22T19:10:40.826Z. `readErrors=0` e `pathVerified=false`.

A normalização REST 7.22.2 foi homologada por suíte automatizada com fixtures derivadas do snapshot real; não houve teste de uso operacional do perfil especial no scheduler, nem prova por captura correlacionada da saída física de cada probe. Próxima rodada: desenhar observabilidade de falha de WAN separada de inacessibilidade de gerenciamento, com diagnóstico local WireGuard e do caminho administrativo, sem novos cortes físicos até existir procedimento controlado. Nenhum alerta WAN novo habilitado.
