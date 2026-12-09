# Provisionamento — etapa 8B.2/8B.3: inicialização e recuperação

Data: 09/12/2026 (BRT). Base da homologação: 372a2b1, branch feature/device-provisioning. Evidências: saídas de terminal fornecidas pelo desenvolvedor.

## Consolidação e implantação

- 33/33 testes focados da etapa 8B.1 aprovados em 2289,575773 ms. Commit 372a2b1 aplicado ao checkout /opt/mkm-routeros-lab; backup restrito /root/mkm-8b1-backup.jaFbdK. Bootstrap Proof respondeu HTTP 400 esperado; API ficou pronta após duas tentativas de curl recusadas na inicialização. Nova coleta em 14:12:24.741 UTC. Cadastro 1 / 10.10.0.4 preservado. Serviços legados ativos.
- Instalação de acl, cluster 16/mkm_lab alterado para start.conf auto e target mkm-routeros-lab.target habilitado em multi-user.target. Backup /root/mkm-8b2-backup.WK6aaI. Nenhum restart nessa configuração. ACL de /run/netns: user::rwx, user:mkm_bootstrap_proof:--x, group::---, mask::--x, other::---. Target específico do laboratório registrado em deploy/lab; não é instalador genérico. Units existentes apontam para checkout e cluster isolados. Não copiar para produção sem adaptar e revisar dependências.

## Recuperação observada

| Teste | Evidência (UTC) | Resultado |
|---|---|---|
| Restart API/monitor/proof | 14:12:24.741, nova coleta | Aprovado |
| Remoção e reconstrução do namespace via target | 14:24:16.072, nova coleta, peer reconciliado, recibo preservado | Aprovado (31 s de procedimento incluindo backup) |
| Interrupção e reconexão wg-mkm | Evento equipment_api_error 14:27:49.552 a 14:28:40.504, nova coleta e online | Recuperação aprovada; classificação incorreta |
| Reboot RouterOS | Uptime de 143226 para 29 s; coleta 14:30:40.454; recibo preservado | Aprovado |
| Reboot VPS | boot ID diferente; kernel 6.8.0-155-generic; 15 unidades ativas; nova coleta 14:37:25.303; ambas APIs saudáveis | Aprovado |

Backup do lab anterior à reconstrução: 288 KiB, catálogo pg_restore validado. Preparação do reboot informada como bem-sucedida pelo desenvolvedor, saída perdida. Verificação pós-reboot confirmou mudança do boot ID, recibo original e novas métricas, com ACL mínima recriada e UDP 51821/51820. Não houve teste de restauração do dump nem evidência de acesso de ponta a ponta de um cliente legado após reboot; apenas saúde da API e estado dos serviços/portas legados. Nenhum novo provisionamento. Resultados de um único equipamento e uma rodada de reboot, não garantia de disponibilidade sob todas as falhas.

## Correção da classificação de indisponibilidade

A queda real foi registrada como MONITOR_TRANSPORT_UNAVAILABLE / api_error. O broker usava UNAVAILABLE para todo timeout de handshake, inclusive TCP pendente após autorização. A correção proposta usa CONNECT apenas durante a fase connecting; cliente já converte CONNECT em CONNECTION_ERROR e scheduler em offline. Timeout de autorização, socket local indisponível, falhas internas e negativas preservam a semântica anterior. Nenhum alargamento de autorização, fallback ou alteração de TLS. Mantido o mesmo orçamento total de handshake. Testes novos cobrem socket remoto pendente e timeout de autorização com conclusão tardia. Resultado de regressão e confirmação em hardware devem ser registrados após execução. Não reclassificar eventos históricos.

## Pendências

Aplicar correção testada ao lab e confirmar evento equipment_unreachable em interrupção controlada; verificar acesso legado pelo notebook. Instalação portátil/recuperável para produção ainda pendente, bem como recuperação espontânea de falhas não testadas, restauração, remoção de RSC temporários, renovação/revogação/desprovisionamento, adoção de histórico e regressão completa. Não houve merge na main.

## Homologacao da correcao — 09/12/2026

- Testes executados: 25
- Aprovados: 25
- Falhas: 0
- Ignorados: 0
- Duracao: 2022,594292 ms
- Timeout remoto e timeout interno corretamente diferenciados.
- Regressao de ativacao, scheduler e transporte aprovada.
- Confirmacao da nova classificacao em hardware pendente.

## Homologacao operacional final — 09/12/2026

- Revisao aplicada: 746f46d.
- Primeira tentativa de deploy revertida por verificacao prematura
  da prontidao HTTP.
- Segunda tentativa aprovada com espera pela API e nova coleta.
- Indisponibilidade TCP simulada exclusivamente no namespace mkm-vpn.
- Classificacao correta: offline / CONNECTION_ERROR.
- Incidente equipment_unreachable aberto e resolvido automaticamente.
- Duracao registrada do incidente: 22,930 segundos.
- Ultima verificacao bem-sucedida: 14:56:46.644 UTC.
- Equipamento recuperado sem novo provisionamento.
- Homologacao dos cenarios previstos na etapa 8B concluida.
