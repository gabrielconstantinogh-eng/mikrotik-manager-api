# 8C.5 — adoção de cadastro legado (incremento backend)

Migration 026 e verificador local dedicado, desligado por padrão. O operador precisa conferir fisicamente identidade/serial e a correspondência entre equipamento e reserva. Nome de identidade não é identificador global nem comprova sozinho que é o mesmo aparelho. Criar reserva/script pelo bootstrap existente (delivery habilitado); antes de importar o script, DBA executa `SELECT public.mkm_adoption_prepare(reserva,equipamento,operador,'identidade-exata');` com parâmetros seguros. Não aceita reserva já reclamada ou equipamento gerenciado, host duplicado ou host legado que pertença ao pool gerenciado. O cadastro antigo permanece intacto durante preparação. A FK preserva histórico e impede DELETE do equipamento enquanto existir intenção, inclusive cancelada; arquivamento é futuro. Cancelar intenção via `mkm_adoption_cancel(reserva,operador)` e encerrar a reserva via lifecycle; não reutilizar a reserva para ativação normal. Não há endpoint novo. A ativação normal não cria um equipamento duplicado para reserva de adoção.

Após bootstrap e REST reportados, executar `scripts/provisioning-adopt.js RESERVA OPERADOR --apply` sob usuário Linux/PostgreSQL dedicado mkm_adoption_verify, peer local, acesso ao socket broker e chave de criptografia do monitor, sem chave CA/SSH e sem senha DB. Variáveis `MKM_ADOPTION_ENABLED=1`, `MKM_ADOPTION_DB_SOCKET`, `MKM_ADOPTION_DB_NAME`, `MKM_ADOPTION_DB_PORT`, `MKM_MONITOR_TRANSPORT_ENABLED=1`, `MKM_MONITOR_TRANSPORT_SOCKET`, `MKM_MANAGED_CA_PATH`, `EQUIPMENT_ENCRYPTION_KEY`. O verificador só obtém candidato e pode confirmar com snapshot, identidade, CPU e observação recente. PostgreSQL revalida elegibilidade, locks de reserva, agente e coleta; troca host e vínculo em uma transação, mantém ID, descrição, favorito, histórico de métricas, configuração de intervalos, credencial administrativa cifrada (não exposta pelo endpoint gerenciado), registra o recibo e auditoria, consome credencial bootstrap. Não modificar endereço legado no pool enquanto intenção ativa. A credencial do monitor legado é substituída; nenhum rollback automático após commit ambíguo. Consultar recibo e audit antes de repetir. O operador deve evitar CRUD e coletas manuais concorrentes fora do lock habitual. Somente métrica CPU inicial é gravada; estado de descoberta/contadores de interfaces permanece e será reconciliado pelo coletor, exigindo revisão na homologação. O teste SQL usa dados sintéticos, não evidencia TLS físico.

## Limite operacional importante

O hub legado e o gerenciado usam 10.10.0.1/24 em redes isoladas distintas; no roteador legado, rotas sobrepostas ao mesmo destino podem colidir. O bootstrap existente recusa rede 10.10.0.0/24, roteamento por política e serviços www/www-ssl existentes; RouterOS tem serviço www-ssl global. Nenhum desses guardrails foi removido. NÃO importar o script em equipamento legado em produção antes de planejar topologia sem conflito, acesso local de emergência e janela de manutenção. Adoção com túneis simultâneos sem interrupção NÃO está implementada. Separar redes ou testar VRF/roteamento e REST antes de qualquer mudança. A migração de host faz o desktop tratar o registro como gerenciado: o acesso WinBox automático via credencial antiga deixa de funcionar no app, mas este incremento não altera túnel, serviço WinBox nem usuário no aparelho; acesso antigo externo depende da topologia e deve ser validado separadamente. Não executar commit real até plano de rede e operação ser aprovado. Nenhum deploy ativo neste incremento.

## Homologacao — 09/12/2026

- 3 testes Node.js aprovados, zero falhas.
- Duracao: 183,738505 ms.
- PROVISIONING_ADOPTION_POSTGRES_OK.
- PROVISIONING_LIFECYCLE_POSTGRES_OK.
- Migrations 001 a 026 validadas.
- Fixtures SQL executados em bancos descartaveis independentes.
- Preservacao do cadastro e historico validada.
- Nenhuma alteracao no laboratorio ativo.
- Transicao de rede em hardware real ainda pendente.
