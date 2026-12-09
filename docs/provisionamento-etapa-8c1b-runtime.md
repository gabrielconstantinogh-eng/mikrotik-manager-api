# Etapa 8C.1B.3 — runtime opt-in da renovação

Migrations 016–018 e respectivos grants continuam pré-requisitos. Listener separado do Bootstrap Proof, role e conta Linux mkm_certificate_renewal, bind fixo IPv4 10.10.0.1:8788 dentro de mkm-vpn. HTTP interno cifrado pelo WireGuard (sem TLS adicional); não publicar no Nginx, host ou Internet. POST /renewal/discover, /renewal/csr, /renewal/poll utilizam os contratos existentes; IP obtido do socket, sem confiar em headers, cache desabilitado, body limit e rate limit por IP. Erros sanitizados. Não imprime tokens nem acessa a chave CA. O namespace é conferido por dev/ino através de referência bind read-only exclusiva da unit. A ACL existente do Bootstrap Proof não é alterada. Compatibilidade do bind mount/systemd e conexão PostgreSQL peer com conta real requer homologação Linux antes de implantação.

Planejamento por ação renewal-plan, flag MKM_CERT_RENEWAL_PLAN_ENABLED=0. Templates de timers distintos: planejamento a cada 15 min após conclusão; assinatura a cada 15 s após conclusão. Ambos usam o mesmo flock do bootstrap, sem concorrência entre workers agendados. A flag de assinatura existente continua desligada. Política alternativa isolation-renewal.nft permite somente 8788 adicional no hub dedicado, não altera a política padrão. Não aplicar manualmente ao host. Instalação posterior deve adaptar paths, cluster específico, dependências, contas, peer auth, firewall, target e validar prontidão, sem alterar serviços legados.

**Não habilitar estes templates agora.** A fila 018 ainda precisa de política de backoff, classificação de falhas permanentes, recuperação de CSR inválida e confirmação independente. Discovery depois da emissão pode retornar idle; o agente deve persistir o job e retomar poll, e o fluxo de recuperação deve ser validado. Nenhuma revogação automática, credencial operacional, enrollment ou alteração RouterOS foi implementada nesta rodada. Não há nova migration. Testes de rotas com inject e banco simulado não comprovam namespace real, regras nft, peer auth ou troca TLS física. Testes anteriores da emissão usam fixtures SQL sintéticas; concorrência real permanece pendente.

## Homologacao — 09/12/2026

- 25 testes Node.js aprovados, zero falhas.
- Duracao: 3516,937274 ms.
- Contratos HTTP, rate limit e isolamento validados.
- Templates systemd e flags de habilitacao validados.
- Nenhuma migration modificada.
- Nenhum servico instalado ou habilitado.
- Homologacao operacional do runtime ainda pendente.
