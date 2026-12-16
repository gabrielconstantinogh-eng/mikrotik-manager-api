# Etapa 12 — Notification Engine e monitoramento proativo

Status: fundação em desenvolvimento; não implantado. Base: 151e49e023162b290477af7a5a342366edb3ab42; release operacional anterior a9782b2, migrations 001–038.

## Evidências da revisão inicial

- monitoring/routes/monitoringRoutes.js: GET /monitoring/events e /monitoring/equipments/:id/links; autenticação existente. Não usar paginação HTTP como fila confiável de eventos.
- monitoring/events/monitoringEventReadService.js: oito tipos de incidente; severidades info/warning/critical; resolução por resolved_at. Confirmar semântica de resolução no escritor antes de publicar recuperação.
- monitoring/events/monitoringEventReadRepository.js: monitoring_events, projeção explícita de details, exclusão de arquivados/isolando no feed global. Não emitir alertas para equipamentos fora do ciclo operacional.
- monitoring/configuration/monitoringConfigService.js: classificação wan_primary/wan_secondary, alerts_enabled, lock compartilhado e reset de estado pendente ao modificar classificação/alerta.
- monitoring/network/linkDiscoveryService.js: identifica rotas default por gateway/interface, escolhe rota ativa preferida sem restringir tabela main; pathVerified sempre false. Não equivale a prova de caminho nem de rota efetiva de tráfego de clientes.
- monitoring/network/linkProbeService.js: dois destinos, três pacotes cada, interface e endereço de origem; falha de execução de uma sonda produz unknown, não offline.
- monitoring/collectors/linkCollector.js: internetStatus depende de pathVerified; persistência atual de métricas diagnósticas não inclui evidência de caminho.
- monitoring/read/monitoringReadService.js: path_verified false e internet_status unknown; frescor e consistência de seis pacotes verificados. Preservar até homologação de isolamento.
- docs/monitoring-throughput.md: disponibilidade compartilha worker/lock; alvo de 10 s não é garantia. Não alterar cadência global para obter alertas.

## Contrato de evidência (proposta)

Distinguir estado de gerenciamento, estado físico/lógico, resultado de sonda, disponibilidade de internet por caminho comprovado e saída default observada. Uma falha REST/TLS/auth não prova falta de energia nem perda de internet. Observação ausente, antiga, fora de ordem ou ambígua é unknown; nunca recuperar um incidente somente por ausência de dados. Interface desabilitada administrativamente não equivale a falha de provedor. Não anunciar failover/failback sem evidência recente de mudança de saída e conectividade da alternativa. Rota default main não demonstra tráfego de toda LAN sob policy routing, ECMP ou VRF. Limitar inicialmente a topologia IPv4 simples explicitamente suportada; demais casos desconhecidos. Não modificar roteamento do cliente automaticamente.

## Política inicial proposta

Offline 30 s, WAN 60 s, recuperação 60 s, cooldown 30 min; lembrete opcional de 60 min (preferência observada no protótipo; confirmar como configuração, não disparar por padrão). Contar observações distintas recentes, não ticks de processamento; respeitar confirmação existente, sem somar atrasos inadvertidamente. Correlacionar cascatas por equipamento e saúde do coletor. Suprimir eventos derivados quando equipamento inacessível; preservar histórico. Agravamento e recuperação real não bloqueados pelo cooldown. Silenciamento com expiração, auditoria e escopo.

## Arquitetura e entrega

1. Auditar escritor de incidentes, schema, retenção, transporte REST e permissões; preparar matriz de evidências e laboratório.
2. Implementar classificação WAN conservadora e teste físico de isolamento; não habilitar path_verified em produção sem evidência.
3. Outbox transacional no PostgreSQL para transições confirmadas, chaves idempotentes por evento/transição/canal/destinatário, fila com leases e retries limitados; expiração e reconciliação de backlog. Entrega externa exatamente uma vez não garantida.
4. Workers Telegram (long polling, chats vinculados) e e-mail (SMTP autenticado, TLS), segredos com chave dedicada e projeção sem segredos. Sem comandos administrativos de roteadores via bot.
5. Controle restrito start/stop/restart e estado persistente, heartbeat, auditoria, privilégios mínimos; sem shell root arbitrário. Falha de canal não bloqueia monitoramento. VPS totalmente indisponível exige monitor externo para aviso.
6. Electron: Notificações, regras, canais, histórico; Minha VPS e central de incidentes. Usar dev:primary apenas após promoção autorizada.
7. Regressão descartável sem .env operacional, simulador e laboratório físico; backup e revisão de ACLs antes de promover.

## Aceitação WAN

- interface UP com provedor indisponível; sonda não pode escapar por outra WAN;
- perda de link primário com secundário funcional; retorno de primário; link secundário indisponível em standby;
- duas WANs com gateway igual, rotas recursivas, rotas em tabelas distintas, ECMP, troca durante coleta, resultado parcial/malformado, observação antiga;
- perda de túnel de gestão: WAN desconhecida; coletor parado: sem tempestade de offline;
- nenhuma alteração de rota ou credencial real; fixtures exclusivamente fictícias.

Pendências desta revisão: localizar escritor de incidentes e migrations, examinar transporte e testes existentes; não houve execução de testes nem alteração de runtime. Esta documentação não é homologação ou instrução de implantação.
