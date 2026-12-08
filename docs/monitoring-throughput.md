# Experimento de throughput — 07/12/2026

Baseline: API 2d6cbb5, 100 equipamentos, 2 WANs/5 peers; P95 136,17 s
hardware, 136,22 s WAN e 136,21 s WireGuard. Idade máxima de estado
132,44 s durante execução. A CPU média baixa não comprova capacidade
porque houve subcoleta.

Esta revisão mantém a configuração homologada por padrão. No laboratório,
usar MONITORING_WORKERS=12, MONITORING_TICK_MS=250,
MONITORING_START_CADENCE=1, MONITORING_PARALLEL_PING=1, DB_POOL_MAX=32.
Pool validado com pelo menos 2*workers+4 conexões; máximo de 12 workers,
40 conexões. Cada processo tem pool próprio. Não aplicar esses valores
em produção sem medir orçamento global de conexões e memória.

Os dois destinos de uma WAN podem ser sondados em paralelo; WANs de
um equipamento continuam sequenciais. A concorrência de pings é limitada
a 2*workers; descoberta REST pode abrir até 3*workers requisições.
A coleta continua exclusiva por equipamento; locks, TLS, transações,
confirmação de incidentes, retenção e intervalos configurados preservados.
Com a cadência de início, hardware, interfaces, WAN e WG usam âncora
da última execução; em execução longa há intervalo mínimo de 500 ms
após conclusão. Não é um scheduler de deadlines absolutos. Disponibilidade
ainda compartilha o worker/lock do equipamento; não há promessa de 10 s
sob saturação ou timeout. A estratégia de fairness existente é mantida.

Testar baseline de 100 dispositivos com mesmas condições, comparar
cadências, cobertura, estados efetivos, CPU, memória, pool e erros.
Em seguida testar latência sintética 135 ms e perfil 3 WANs/1 peer.
Não alterar main nem implantar esta revisão até homologação. O teste
de falhas mistas e a separação completa de lanes de disponibilidade
e WAN permanecem pendentes. Nenhuma migration nova.
