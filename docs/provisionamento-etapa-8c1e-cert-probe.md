# 8C.1E.3 — homologação de operações de certificado via SSH

Implantação de leitura em 09/12/2026: commit bd2cd1f; migrations 001–022 aplicadas somente no banco mkm_routeros_lab, peer auth mkm_maintenance aprovado, unit mikrotik-maintenance-probe@1.service status ok, equipamento online 16:37:11.674 UTC. Backup /root/mkm-8c1e3-backup.n88YaD (catálogo verificado, não restaurado). Sem timer ou troca de certificado.

Probe descartável opt-in usa o agente não-root e o pin SSH cadastrado. Inspeciona fingerprint REST atual, gera CSR RSA 2048 no roteador, recupera somente CSR pública, assina com CA descartável de 120 dias dentro de PrivateTmp (sem acesso à CA real), importa certificado não confiável e associa a chave local, valida fingerprint e chave, remove objetos próprios e confere que o REST permanece no certificado original. Não insere certificado no banco, não usa credencial de renovação HTTP e não modifica serviços, usuários ou configuração do roteador pelo código do agente. Requer ampliação temporária local do grupo para read,ssh,write,ftp, sem sensitive, policy, reboot ou APIs; FTP deve estar desabilitado. Não realizar outras operações de certificados simultaneamente: RouterOS usa nomes fixos para arquivos de CSR/chave; o probe recusa objetos preexistentes. Restaurar read,ssh imediatamente após o probe, inclusive se falhar. Erros não apagam objetos parcialmente criados; revisar com acesso local, não repetir às cegas. Sem recuperação automática de chave descartável após falha.

A passphrase aleatória é transitória: arquivo OpenSSH RemoteCommand 0600 dentro de PrivateTmp, removido a cada chamada, nunca em argv; CA/chave temporárias removidas no finally, sem garantia contra SIGKILL. Não registrar saída SSH bruta. A visibilidade do comando em logs/jobs RouterOS ainda precisa ser validada; não usar com CA real antes dessa revisão. A conta write/ftp tem privilégios amplos e a lista de operações na VPS não é ACL do roteador. Próximo: protocolo de trabalho central persistente, role de submissão de CSR sem token, instalação usando CA verdadeira e política de confirmação/recuperação. Probe não habilita listener, planner, signer ou timer.

## Homologacao fisica — 09/12/2026

- 3 testes Node.js aprovados.
- OPENSSH_REMOTE_COMMAND_OK.
- SSH_CSR_OK.
- DISPOSABLE_CA_SIGN_OK.
- SSH_CERTIFICATE_IMPORT_OK.
- SSH_CERTIFICATE_CLEANUP_OK.
- Monitoramento online com coleta em 16:44:40.414 UTC.
- Certificado original e recibo de ativacao preservados.
- Nenhum timer habilitado.
