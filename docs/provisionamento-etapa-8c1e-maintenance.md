# 8C.1E — transporte de manutenção SSH

Homologação física de transporte em 09/12/2026: hEX lite RouterOS 7.22.2, `mkm-maintenance` com read,ssh, origem exclusiva 10.10.0.1/32, WireGuard dedicado, SSH com senha desabilitada e strong-crypto. Peer conferido no kernel com cadastro PostgreSQL, chave Ed25519 individual, host key RSA 2048 fixada na primeira conexão após conferência do peer. `SSH_MAINTENANCE_READ_OK`, identidade LAB-MIKROTIK. Pin inicial obtido via ssh-keyscan dentro do túnel; não houve comparação independente local. Nenhuma escrita RouterOS homologada.

Novo contrato: migration 022 vincula cadastro SSH a recibo de ativação; DBA registra pin SHA256 após verificação autorizada. A role LOGIN mkm_maintenance usa peer local e somente EXECUTE em mkm_maintenance_target; não recebe credenciais REST, chave CA nem permissão de assinatura/revogação. Lookup exige vínculo ativo, peer instalado, pool e monitor habilitados. Não expor CLI nem conceder membership à API. Pin não é chave privada; nunca registrar chave privada no banco. Rotação/revogação do cadastro é operação administrativa controlada; sem atualização automática de pins.

Arquivos por reserva: <MKM_MAINTENANCE_KEYS_DIR>/<id>/id_ed25519 e known_hosts. Diretórios root-owned sem escrita de grupo/outros, arquivos root-owned, chave 0400 ou 0440 com grupo exclusivo mkm_maintenance (para execução não-root, usar 0440); known_hosts contém exatamente uma linha IP ssh-rsa blob, validada pelo hash cadastrado. Não copiar chave do laboratório para repositório, output ou backups comuns. A unit deve usar usuário sem shell, diretório de código confiável root-owned, peer auth PostgreSQL, namespace dedicado e ambiente sem segredos compartilhados. Verificar acesso do usuário à chave e socket; chave root:grupo não deve ser alterável pelo agente. OpenSSH usa arquivo fixo, sem agente, proxy, senha, forwarding, multiplexação ou fallback de host key; timeout e limite de saída. A operação inicial é apenas leitura de identidade, não retorna texto arbitrário. Revalidação depois da leitura não encerra sessões já iniciadas; futura escrita exige coordenação adicional de revogação. Isolamento de rede compartilhado não restringe por si só o agente a um único destino; a chave e o pin por reserva e autorização do comando são controles adicionais. A conta SSH remota, quando receber escrita, terá poderes amplos no RouterOS: allowlist do agente não é ACL imposta pelo roteador. Não ampliar permissões agora.

Unit template e env desabilitados por padrão; não instalar nem ativar automaticamente. Próximo: homologar serviço não-root, operações fixas de CSR/importação (transferência da chave privada TLS proibida), persistência da fila sem token no roteador, troca e confirmação independente. Migrations 016–022 ainda não instaladas no laboratório. O listener HTTP de renovação permanece desabilitado; contratos anteriores precisam ser adaptados, não descartados nem ativados sem revisão. Sem timer nesta etapa.

## Homologacao — 09/12/2026

- 24 testes Node.js aprovados, zero falhas.
- Duracao: 548,333036 ms.
- PostgreSQL 16: MAINTENANCE_TARGET_POSTGRES_OK.
- Migrations 001 a 022 validadas em banco descartavel.
- Autorizacao, pin SSH e restricoes de execucao validadas.
- Implantacao systemd em ambiente real pendente.
