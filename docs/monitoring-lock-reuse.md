# Throughput v2: reuso controlado de sessões de lock

Segunda revisão experimental sobre 058663b. A comparação entre cotas de
0,5 e 0,75 vCPU mostrou melhora de cadência, mas uma atualização da
página Minha VPS falhou segundo o desenvolvedor. A cota volta para
0,5 vCPU. Não alterar o serviço operacional.

MONITORING_REUSE_LOCK_CONNECTIONS=1 permite devolver ao pool somente
uma sessão de lock negativo de equipamento após pg_advisory_unlock
confirmado e consulta a pg_locks confirmando ausência de advisory locks
concedidos naquela sessão. O padrão é 0. Lock global, lock ocupado,
falha de aquisição, perda de sessão, unlock não confirmado ou sessão
não limpa continuam descartados. Exclusividade por equipamento e
callback de perda durante trabalho protegido permanecem. Uma falha
durante liberação não permite reuso. A verificação acrescenta uma
consulta por liberação; medir custo líquido em vez de presumir ganho.

getLockStats expõe contadores cumulativos de conexões solicitadas,
aquisições, conflitos, perdas, descartes, devoluções e tempo acumulado
de conexão/aquisição/liberação. Não contém dados de credenciais.
O runner pode observar eventos connect/remove do pool separadamente:
connectCount de getLockStats conta empréstimos, não novas sessões.
A revisão não muda TLS, cadência, consultas dos coletores, número
de workers, lock global, retenção ou migrations. Separação de lanes,
consultas redundantes e custo HTTPS serão avaliados em etapas futuras
para evitar misturar variáveis. Rodar suíte unitária, teste com
PostgreSQL descartável e repetir 100 dispositivos a 0,5 vCPU.

Os testes novos não foram executados pelo autor do commit no ambiente
da VPS. Não implantar sem validar os testes e comparar as métricas.
