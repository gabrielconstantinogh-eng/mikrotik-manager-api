# Etapa 12.2.3 — isolamento de sondagens WAN

Status: protocolo preparado, evidência física pendente. Não habilita pathVerified.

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
