# Database Optimization & Scalability — Fase 1

## Preparação e backup

1. Homologue primeiro em um PostgreSQL descartável da mesma versão da
   produção. Use uma cópia representativa com dados sanitizados para testar
   duração da DDL, espaço de pico, tempo de retenção e planos.
2. Antes da janela, confirme que a migration 007 está registrada e a 008
   ainda está pendente. Registre o commit em uso, gere o relatório de
   capacidade com o código desta branch e confira espaço para o novo
   índice coexistir temporariamente com os anteriores e para o WAL.
3. Na janela, suspenda a entrada de requisições de escrita e pare
   `mikrotik-monitor.service` e `mikrotik-retention.timer`. Aguarde
   `mikrotik-retention.service` terminar. Pare a API antes da troca de
   versão para evitar deploy misto. Registre o último estado dos serviços.
4. Use o procedimento de backup existente para gerar um dump consistente
   em formato customizado. Por exemplo, com autenticação configurada via
   libpq e com o destino num volume separado:

   ```sh
   pg_dump --format=custom --file=/caminho/backup-pre-008.dump --dbname=nome_do_banco
   pg_restore --list /caminho/backup-pre-008.dump
   ```

   Proteja o dump como dado do cliente e mantenha separadamente a
   configuração e os segredos necessários ao restauro. Valide a recuperação
   em outro banco antes de depender do backup.

Valores não finitos já armazenados por escrita legada ou direta podem
bloquear a agregação de um lote quando vencerem, porque as tabelas de
rollup exigem agregados finitos. Em homologação, verifique se existem com
a consulta abaixo. Se houver ocorrências, investigue a origem e trate os
registros em uma operação separada com backup. A migration exclui esses
valores da seleção para backfill e preserva as linhas históricas.

```sql
SELECT id, equipment_id, metric_type, collected_at
FROM monitoring_metrics
WHERE value IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)
LIMIT 20;
```

## Aplicação e validação

Com os serviços parados e a nova versão preparada, aplique uma vez ao
banco correto. O arquivo controla sua transação. Execute com parada no
primeiro erro:

```sh
psql --dbname=nome_do_banco --set=ON_ERROR_STOP=1 \
  --file=migrations/008_monitoring_storage_optimization.sql
```

A migration segura o advisory lock de retenção e executa DDL transacional.
A criação do índice é convencional, dentro da transação, e pode bloquear
escritas na tabela de métricas. A janela deve considerar o volume do
histórico. Se a operação falhar, confirme o rollback e a ausência do
registro da 008 antes de reavaliar a causa.

- Confira o registro da 008, a tabela de estado atual e os três índices
  restantes no histórico bruto (PK, cronológico e composto).
- Antes de reativar a retenção, compare a quantidade de linhas históricas
  com o resultado anterior à migration. Compare os recursos absolutos
  com amostras legadas e confira a configuração de um equipamento antigo
  e de um recém-configurado.
- Suba a API e o monitor com a mesma revisão. Verifique rotas de recursos,
  WAN e WireGuard, o histórico legado e a chegada das novas amostras.
  Confirme timestamp e tipos de dados. As métricas absolutas devem atualizar
  o estado atual, e o inventário WireGuard deve manter os contadores.
- Reative o timer após aceitar o novo comportamento. Observe cada estágio
  da retenção, a duração e o backlog. A primeira execução pode ter vários
  dias adicionais para consolidar. O limite padrão é 10 lotes de 10.000
  linhas por estágio a cada execução.
- Execute `node scripts/monitoring-capacity-report.js` antes e depois.
  Estimativas do catálogo podem estar atrasadas e espaço liberado por
  exclusões costuma ser reaproveitado internamente pelo PostgreSQL.
- Para repetir o teste integrado, aponte `MONITORING_TEST_DATABASE_URL`
  para um banco descartável cujo usuário possa criar schemas e execute
  `npm test`. O teste cria e remove um schema próprio.

## Recuperação

Se o erro ocorrer antes do commit da migration, mantenha a versão anterior
em serviço após confirmar o rollback e a API saudável. Se a migration já
tiver sido aplicada e for necessário desfazer a implantação, suspenda
novamente API, coletor e retenção. Restaure o backup para um banco separado,
valide-o com o commit anterior e só então redirecione os serviços conforme
o procedimento de recuperação. Preserve o banco pós-008 para investigar e
reconciliar dados coletados após o backup antes de autorizar a troca.
Uma troca para o backup retorna ao estado do instante do dump. Voltar
somente o código não desfaz o novo default, os índices nem as consolidações
que a retenção já tiver executado. Esta fase não programa `VACUUM FULL`.

## Próximos testes

- Medir coletas, retenção e consultas concorrentes na configuração de
  referência. Variar WANs e peers, tráfego de leitura, tamanho do histórico
  e volume de atraso acumulado.
- Registrar CPU, RAM, I/O, WAL, espaço livre, duração dos ciclos e latência
  p50/p95/p99. Comparar `EXPLAIN (ANALYZE, BUFFERS)` em homologação antes e
  depois para as consultas por escopo e para as etapas da retenção.
- Observar crescimento de dados, índices e tuplas mortas ao longo de
  vários ciclos de autovacuum. Medir tempo para recuperar o atraso de
  retenção enquanto a coleta continua.
