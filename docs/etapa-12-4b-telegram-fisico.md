# 12.4B — Telegram com RouterOS físico

Base homologada: dcb3d8e. Objetivo: observar abertura e recuperação
reais produzidas pelo monitor existente do equipamento de laboratório,
e entregar ambas pelo Notification Engine e Telegram.

## Estratégia de isolamento

A documentação das etapas 8/10 registra /opt/mkm-routeros-lab, cluster
16/mkm_lab, banco mkm_routeros_lab, porta 55432, socket Unix, endereço
10.10.0.4 e equipamento LAB-MIKROTIK, posteriormente LAB-FINAL (ID 3,
reserva 4). Não presumir que esses serviços continuam ativos ou que esse
ID continua válido. Executar preflight somente leitura primeiro.

Não atualizar o checkout operacional nem o checkout físico, não aplicar
migrations ao banco físico, não reiniciar serviços. Usar o escritor de
eventos já ativo; ler apenas metadados confirmados de equipment_unreachable
da origem física, em transação read-only. Espelhar a transição real e
enfileirar no banco descartável 001–043 numa única transação de destino.
O adaptador experimental é limitado a um equipamento, um destinatário,
um incidente novo após armar, e sua recuperação. Não simular resultados
de sondas nem escrever no equipamento. Não notificar WAN/failover.

O bridge não é publicação transacional na origem e não é durável entre
reinícios: a sessão descartável inteira deve ser abandonada em caso de
falha. O hook transacional definitivo do escritor permanece para a etapa
12.6. Não se afirma exatamente uma entrega externa. Preflight não coleta
credenciais. Roteiro físico preparado após confirmar a origem ativa; quatro testes do bridge aprovados pelo operador.

## Critérios

- Baseline online recente, sem incidente aberto, identidade física inequívoca.
- Interrupção manual somente no equipamento de laboratório após armar.
- Uma abertura real confirmada pelo monitor e entregue pelo Telegram.
- Sem novas entregas durante a indisponibilidade observada.
- Recuperação do acesso e resolução do mesmo evento, entrega de recuperação.
- Encerrar sessão, revogar destinatário e remover banco descartável.
- Não comprova falha de operadora ou isolamento WAN.

## Correção de origem e roteiro físico

Preflight anterior confirmou 4/4 testes e mostrou LAB-FINAL antigo offline
(CONNECTION_ERROR, 10.10.0.4, ID 3). Consulta comparativa mostrou a origem
atual correta: mikrotik_manager / 5432, LAB-MIKROTIK ID 4, 10.11.0.4,
online, monitoramento ativo e zero incidentes abertos. O antigo lab 55432
não será utilizado. Nenhuma correção do cadastro antigo nesta etapa.

telegram-physical-source.js executa somente consultas SQL fixas por psql
via identidade peer postgres já existente, ambiente limpo, socket explícito,
default_transaction_read_only=on, timeout de statement e lock e escopo fixo
por ID/nome/host. Não é uma role dedicada com ACL mínima: essa é uma
restrição de execução do ensaio, não uma barreira contra código arbitrário
executado como root. Não cria roles/grants nem escreve na origem. Banco
alvo descartável, socket privado, migrations 001–043. Baseline checada
novamente após confirmação do Telegram; somente evento novo após armar.
O operador desconecta ether1 somente do equipamento de laboratório, aguarda
alerta de abertura e 30s de observação offline sem novos jobs, reconecta e
aguarda resolução do mesmo evento. Limite de 5 minutos por transição.
Duas entregas confirmadas, revogação e remoção do container. Em falha ou
interrupção, reconectar imediatamente. O monitor principal registrará os
incidentes normalmente; a origem não é totalmente descartável. Não usar
em equipamento que atende tráfego de terceiros. O teste não prova cooldown
entre dois incidentes distintos nem WAN/failover. IDs espelhados são locais
à instância descartável; cabeçalho identifica a origem real #4.
Roteiro novo ainda não executado.
