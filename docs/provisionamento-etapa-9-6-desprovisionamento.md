# Etapa 9.6 — fila de desprovisionamento, purga e agendamento

Incremento preparado sobre API 671578c650989209c2b507001f94ee20b4d27eb7. Migration 027 exige 026 e todas as anteriores. O instalador de desenvolvimento não aplica migrations em banco ativo, não instala unidades e não habilita funcionalidades. Nenhuma exclusão de dados reais autorizada por esse instalador. Testes PostgreSQL usam dados fictícios, observações sintéticas; o teste de kernel separado prova o verificador de ausência, não uma purga integrada em produção.

## Contratos

Com PROVISIONING_ENABLED=1 e MKM_DECOMMISSION_ENABLED=1, operadores autorizados por PROVISIONING_USER_IDS submetem POST /provisioning/decommission/:id com mode archive/purge e confirmation literal ARQUIVAR ID/EXCLUIR ID (ID da reserva). HTTP 202 não significa conclusão. GET no mesmo caminho consulta status. Somente o executor dedicado recebe as funções de processamento. As grants da API são explícitas, não conceder funções DBA. Cada pedido é idempotente; archive concluído pode receber novo pedido de purge, sem alterar pedido em andamento. O ator precisa continuar ativo. Jobs bloqueados/denied exigem revisão administrativa; sem cancelamento/upgrade implícito.

Executor usa transação, lock do agente 704007, lock de certificado e reserva 704008, lock negativo do equipamento e lock 704005 da retenção na purga. Solicita revogação via migration 025; somente após ausência do peer e de prefixos sobrepostos observados no hub dedicado, observação recente do agente e revogação confirmada pode finalizar. O serviço dedicado lê kernel na namespace, exige identidade do hub e somente uma interface WireGuard. A prova não abrange outros namespaces/host legado; antes de implantar, exigir pool gerenciado exclusivo e conferir ambos os hubs, endereços locais e ausência de modificações externas ao agente. A capacidade NET_ADMIN do executor fica restrita à namespace; revisar unit e peer auth. Não instalar automaticamente neste incremento. O estado da fila e finalização devem ser homologados com agente e kernel em um mesmo laboratório antes de habilitar. Timer per-reserva antigo pode continuar disparando sem autorização de manutenção; não equivale a remover suas chaves ou journals do disco.

## Purga

DELETE do equipamento exclusivamente pelo fluxo dedicado e após isolamento. Cascades removem configurações, métricas brutas, rollups, recursos latest, interfaces, peers, eventos e estados. Recibos de ativação/adoção têm vínculo nullable, explicitamente desvinculado somente pelo worker, mantendo FKs RESTRICT; audit e chaves públicas/certificados revogados permanecem. Não apagar reserva/tombstone: a chave antiga não pode ser reutilizada. A exclusão e a liberação do pool ocorrem numa transação. Se o pool já estava desabilitado antes do pedido, permanece desabilitado. Históricos em backup seguem política de retenção; exclusão irreversível pela aplicação, não garantia de apagamento físico imediato. VACUUM normal disponibiliza espaço para reutilização; VACUUM FULL não automatizado. Não fundir histórico de IDs diferentes.

## Limpeza opcional

GET /provisioning/decommission/:id/cleanup somente após isolamento central. Gera RSC sem senhas/chaves privadas, vinculado à chave pública e tag da reserva; usa fingerprints dos certificados conhecidos, não nome de certificado genérico. Importar somente via acesso local administrativo após backup. Recusa interface diferente e alguns objetos extras; não é restaurador de configuração anterior, não remove regras externas/usuários sem marca esperada. Usuário SSH de manutenção de instalações antigas sem tag exige limpeza manual, como também arquivos .rsc e demais objetos que o operador tenha modificado. Não executa automaticamente, não reseta WAN/LAN/NAT, não fecha SSH global, não restaura IP/porta anterior do www-ssl. O gerador foi testado estruturalmente; sintaxe/comportamento em RouterOS físico ainda devem ser homologados.

## Renovação

MKM_MAINTENANCE_BATCH_ENABLED=0 por padrão. Novo seletor SQL retorna apenas IDs SSH matriculados e elegíveis; dois timers globais (SSH e verificador independentes) processam um ID por ciclo com cursor circular, evitando timer individual por equipamento. Usa os workers já existentes, com flock por ID para SSH; desabilitar os timers individuais antes de ativar os globais, inclusive verificador. Manter planejamento e assinatura globais existentes; configurar roles e paths reais do lab e testar falha/retry de scheduler. GET /provisioning/maintenance/:id informa matrícula SSH elegível, não garante que arquivos estejam válidos ou timers ativos. Chave privada SSH precisa ser gerada e guardada por serviço isolado, chave pública vinculada à reserva entregue via bootstrap/prova, host key validada sobre peer autenticado e acesso testado antes de registrar matrícula e credencial SSH. Esse protocolo de matrícula inicial ainda não implementado; LAB-ELECTRON #2 continua sem renovação garantida até matricular. Não conceder write/ftp automaticamente nem reutilizar uma chave SSH compartilhada. Não concluir 9.6 ou promover produção antes da homologação.

## Homologacao integrada

- Suite Node.js: 428 aprovados, 0 falhas, 7 ignorados.
- Electron: 13 aprovados, 0 falhas.
- Migrations 001 a 027 validadas.
- PROVISIONING_DECOMMISSION_POSTGRES_OK.
- PROVISIONING_LIFECYCLE_POSTGRES_OK.
- PROVISIONING_ADOPTION_POSTGRES_OK.
- DECOMMISSION_REAL_PEERS_INSTALLED_OK.
- DECOMMISSION_NO_PURGE_BEFORE_KERNEL_OK.
- DECOMMISSION_REAL_KERNEL_OVERLAP_BLOCK_OK.
- DECOMMISSION_PURGE_REUSE_AND_HISTORY_OK.
- DECOMMISSION_INTEGRATED_RUNTIME_OK.
- Laboratorio ativo preservado.
- Matricula SSH automatica e limpeza fisica ainda pendentes.
