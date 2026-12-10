# Etapa 9 — Fechamento do provisionamento integrado (API)

**Data:** 10/12/2026  
**Status:** fluxo principal homologado no laboratório físico; fechamento de código sujeito à regressão geral e revisão do merge. Produção não promovida.

Este documento complementa, sem substituir, `provisionamento-etapa-9-6-desprovisionamento.md`, `provisionamento-etapa-9-6-matricula-ssh.md`, `provisionamento-etapa-9-6-expurgo-chaves.md` e os documentos da etapa 8C. Os relatos abaixo se referem ao laboratório, não à produção.

## 1. Arquitetura consolidada

O Electron solicita uma reserva à API autenticada e exporta um script RouterOS confidencial. A reserva tem prazo, IP e credenciais individuais. O MikroTik gera sua própria chave WireGuard, faz claim HTTPS e comprova o túnel no listener privado do hub. A CSR TLS é gerada no roteador; somente a CSR sai dele. A CA na VPS emite o certificado, e o script configura o REST restrito ao hub. Uma verificação independente confirma identidade, certificado e acesso antes da ativação. O monitoramento central usa o REST autenticado e coleta dados sem depender da sessão do Electron.

O plano de controle fica no PostgreSQL. A API não recebe a chave privada da CA nem as chaves SSH de manutenção. O hub dedicado `mkm-hub`, na namespace `mkm-vpn`, separa o pool gerenciado da VPN legada. A prova de ausência no kernel se refere a esse hub; a exclusividade do pool e os demais pontos de acesso são requisitos de implantação.

## 2. Ciclo de vida e persistência

| Migration | Função |
|---|---|
| 025 | Ciclo de vida, quarentena, revogação e encerramento controlado |
| 026 | Adoção controlada, preservação de identidade cadastral e histórico |
| 027 | Fila de desprovisionamento, arquivamento e purga |
| 028 | Matrícula SSH automática por reserva |
| 029 | Expurgo das chaves SSH revogadas e recibo persistente |

A solicitação de desprovisionamento não equivale à conclusão. O executor confirma isolamento antes de finalizar. Arquivar conserva o cadastro e o histórico conforme retenção, com IP em quarentena. Excluir permanentemente remove o cadastro operacional e os dados de coleta do banco ativo e pode liberar o IP após verificação. Recibos mínimos de auditoria e revogação permanecem. A exclusão não garante remoção imediata de blocos do disco nem de backups.

A limpeza opcional RouterOS é exportada somente após confirmação central do isolamento. Deve ser executada por acesso administrativo local, após backup, no roteador correspondente à reserva. Usa tags e identidade WireGuard; não restaura a configuração anterior integralmente nem reseta LAN/WAN/NAT. Scripts antigos devem ser descartados.

## 3. Matrícula SSH automática e separação de privilégios

O roteador solicita a chave pública ao listener interno após prova WireGuard. O executor gera Ed25519 por reserva e conserva a privada no diretório oficial protegido. A instalação RouterOS usa usuário `mkm-maintenance`, origem limitada ao hub, autenticação por chave e sem encaminhamento SSH. Configurações SSH preexistentes conflitantes são recusadas. O grupo remoto possui permissões amplas de escrita e FTP necessárias ao mecanismo atual de renovação; não deve ser tratado como uma ACL de comandos imposta pelo RouterOS.

A confiança inicial no fingerprint do host SSH deriva do peer WireGuard autenticado e do /32 exclusivo, não de confirmação humana independente. A identidade retornada via SSH deve coincidir com a identidade confirmada via REST. Pin e credencial de renovação são registrados atomicamente; não se substitui automaticamente um pin existente.

Durante a reserva #3, o executor criou a chave, mas falhou com EPERM na troca de UID: `setresuid` foi recusado e CAP_SETUID não estava efetiva. O teste direto com systemd confirmou leitura como `mkm_maintenance` sem capacidades. A correção separou o gerador root restrito do verificador não privilegiado, com protocolo fechado em socket Unix privado. Não se removeu NoNewPrivileges nem se executou SSH remoto como root. A causa administrativa da ausência de CAP_SETUID não foi determinada; a arquitetura final não depende dessa transição.

## 4. Renovação TLS global

O fluxo normal planeja renovação quando restam até 30 dias de validade. O worker de manutenção gera nova chave TLS e CSR no roteador via SSH fixado, o assinador emite o certificado, a manutenção importa e troca o serviço REST, e o verificador independente confirma o fingerprint antes da revogação do certificado anterior. O journal local permite retomar o processo e é removido após confirmação. A política de 30 dias deve ser mantida; não editar validade dos certificados nem alterar relógios para testar.

Agendamento do laboratório: matrícula a cada 5 s, desprovisionamento a cada 15 s, manutenção SSH e verificação global a cada 30 s, emissão a cada 15 s, planejamento a cada 15 min (intervalos após execução conforme as units). Não depende de timer individual por roteador. A prontidão de matrícula não prova que os timers estão ativos.

## 5. Expurgo automático

A migration 029 e o executor de matrícula permitem remover arquivos oficiais de chaves após encerramento, revogação e ausência do peer antigo no kernel. A autorização usa a reserva, não apenas o IP. A validação de arquivos rejeita links e objetos desconhecidos; a operação é retomável. Recibo no PostgreSQL contém estado e horário, não chave privada. Cópias manuais externas, snapshots e backups não são abrangidos. Unlink não é apagamento físico garantido.

## 6. Evidências da homologação física (10/12/2026)

Hardware: hEX lite, RouterOS 7.22.2. Banco e API do laboratório separados do ambiente principal.

| Reserva | Equipamento | Resultado |
|---|---|---|
| 1 | LAB-MIKROTIK / 10.10.0.4 | Exclusão permanente confirmada, IP liberado, chave oficial removida |
| 2 | LAB-ELECTRON / 10.10.0.5 | Arquivado, histórico preservado, limpeza RouterOS executada |
| 3 | LAB-FINAL / 10.10.0.4 | Bootstrap interrompido na entrega SSH; encerrado, IP liberado e chave oficial removida |
| 4 | LAB-FINAL / 10.10.0.4 | Equipamento cadastral 3; provisionado, ativado, matriculado e online |

Renovação antecipada autorizada somente para a reserva 4: job 2, certificado anterior 5, novo 6. Emissão 04:35:41 UTC; confirmação e revogação do anterior 04:36:30 UTC; coleta online 04:36:40 UTC. Certificado 6 válido até 10/03/2027 04:35:41 UTC. Todos os marcadores de planejamento, CSR, assinatura, restauração da política normal, confirmação, TLS real, monitoramento e limpeza do journal passaram. Execução do instalador: 1m38s. A coleta posterior confirma recuperação/continuidade da operação, mas não mede indisponibilidade durante a troca.

Expurgo real: reserva 1 removida às 04:54:11 UTC; reserva 3 às 04:54:23 UTC. `ACTIVE_KEY_4_UNCHANGED_OK`, `MONITOR_AFTER_KEY_GC_OK`. Equipamento 3 online, coleta 04:54:17 UTC. Execução: 21s. API e banco conectados. A chave ativa foi preservada integralmente.

## 7. Testes e diagnóstico final

| Entrega | Evidência |
|---|---|
| Desprovisionamento | 428 testes Node aprovados, 7 ignorados; migrations 001–027; testes PostgreSQL e kernel integrados, conforme diário 9.6 |
| Matrícula inicial | 49/49 Node; migrations 001–028; MAINTENANCE_ENROLLMENT_POSTGRES_OK |
| Serviços separados | 12/12 regressão; socket e OpenSSH no systemd real; homologação física da reserva 4 |
| Expurgo | 37/37 Node; migrations 001–029; MAINTENANCE_KEY_GC_POSTGRES_OK; homologação no laboratório |
| Diagnósticos | 16/16 Node; sintaxe e regressão dos geradores aprovadas |

Os números são de execuções específicas, com testes parcialmente sobrepostos; não devem ser somados como se fossem casos únicos. A regressão geral final deve ser executada no worktree isolado. A alteração de diagnósticos foi testada no gerador JavaScript, mas não foi implantada nem reimportada em hardware nesta homologação.

O novo gerador distingue TLS_CSR, TLS_ISSUE, TLS_IMPORT, REST_SETUP, SSH_KEY, SSH_SETUP e REST_REPORT. O identificador é fixo por etapa, evitando incluir credenciais ou respostas brutas na mensagem. Mantém o tratamento de falha fechada; o operador deve revisar objetos e estado da reserva antes de repetir. Falhas anteriores ao bloco de entrega continuam com os diagnósticos próprios do bootstrap. Não existe telemetria automática de todos os erros do terminal RouterOS na interface nesta entrega.

## 8. Fechamento, revisão e implantação

Repositório API: `feature/device-provisioning`, base remota revisada `9bdd075`. Os incrementos 029 e diagnóstico estavam no worktree `/opt/mkm-9-6-key-gc.F884Ng` ao fim dos testes. Consolidar em commits separados, publicar a branch e revisar contra `main` antes do merge. O merge do código não é uma implantação.

Ambiente de laboratório: API loopback 3001, PostgreSQL `mkm_routeros_lab` (55432), namespace e serviços dedicados. A produção usa outro banco e runtime. Não executar migrations, copiar unidades, mudar flags ou reiniciar produção por consequência do merge. A futura promoção exige backup, revisão de configuração/roles, exclusividade do pool, teste de migração e plano de reversão. A versão do gerador efetivamente implantada deve ser verificada antes de afirmar que novos .rsc têm os códigos de diagnóstico.

Pendências fora deste fechamento: gateway administrativo WinBox/SSH para gerenciados, promoção planejada à produção, gestão de cópias externas das chaves e ampliação da telemetria de erros, se necessária. O MVP ainda não está declarado pronto.
