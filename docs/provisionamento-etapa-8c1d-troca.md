# Etapa 8C.1D — integração de troca controlada

Gerador RSC sem segredo para selecionar exclusivamente o certificado candidato do job. Exige journal ready:<fingerprint>, certificado com chave privada, endereço gerenciado e serviço REST ativo em 8443. Recusa certificado anterior divergente. Reexecução com candidato já selecionado não modifica o serviço. Não altera firewall, credenciais, túnel, porta, TLS version ou confiança dos certificados; não remove certificados. Operador deve validar o perfil de isolamento inteiro, acesso local e ausência de operações concorrentes antes da troca. Testes estáticos não demonstram execução no RouterOS. A troca é opt-in e manual; não há rollback automático.

Comando local `node scripts/certificate-renewal-confirm.js <reserva> <job>` requer `MKM_CERT_RENEWAL_CONFIRM_ENABLED=1`, ambiente legítimo do monitor, CA gerenciada, transporte isolado e membership explícito na role NOLOGIN `mkm_certificate_verifier`. Usa cliente dedicado do pool existente e SET ROLE; a role não é concedida por este incremento. Não dar membership a signer, listener, broker, desktop ou contas não confiáveis. O processo precisa da chave de criptografia já utilizada pelo monitor, nunca da chave da CA. O comando imprime somente status; exit 0 para confirmed/already_confirmed, 2 para resultado negativo ou inconclusivo, 1 para erro (commit potencialmente desconhecido). Não executar usando ambiente de produção nem usar SET ROLE em processos do monitor compartilhados. Nenhuma implantação neste incremento.

Antes da futura homologação física: backup, acesso local, deploy isolado das migrations e roles, teste de permissões REST com valores canário inofensivos em source/arquivo/scheduler (sem tokens reais), enrollment e staging controlado. A proteção de segredo persistente ainda não foi comprovada. Se leitura REST expuser canário, redesenhar autenticação/armazenamento em vez de instalar scheduler com segredo. Manter RSC e passphrase protegidos e descartar cópias após staging. O gerador não instala automação permanente.

Após staging, gerar RSC de troca a partir do fingerprint registrado pelo banco (não confiar só em relato do roteador). Confirmar imediatamente pela VPS. Se a confirmação falhar ou for ambígua, não repetir troca nem restaurar certificado automaticamente: interromper qualquer verificador concorrente e consultar como DBA o job, `confirmed_at`, `new_certificate_id` e `revoked_at` dos dois certificados. Somente se comprovado que o anterior continua autorizado e válido, o novo não foi confirmado e não existe confirmação em andamento, pode-se considerar selecionar manualmente o anterior pelo nome e fingerprint exatos com acesso local. Se já confirmado, manter o novo; investigar sem reativar certificado revogado. Não remover chaves ou journals antes da resolução. A evidência do SQL confirma a revogação para novas conexões do monitor, não CRL/OCSP global.

Ainda pendentes: teste integrado de serviços e assinatura/entrega/confirmação em ambiente real, homologação física, recuperação de instalação parcial/expiração, proteção da credencial, agendamento no RouterOS e integração ao provisionamento futuro. Sem nova migration ou dependência npm.

## Homologacao — 09/12/2026

- 16 testes Node.js aprovados, zero falhas.
- Duracao: 409,349351 ms.
- Gerador de troca controlada e comando de confirmacao validados.
- Nenhuma alteracao no laboratorio ativo.
- Homologacao fisica e agendamento permanente pendentes.

## Homologacao fisica de permissoes — 09/12/2026

- RouterOS 7.22.2 em hEX lite.
- Baseline REST, CA, SAN e fingerprint aprovados.
- Usuario mkm-monitor conseguiu ler os tres canarios:
  - System Scripts: source.
  - Scheduler: on-event.
  - Files: contents.
- Nenhuma credencial real utilizada.
- Objetos temporarios removidos.
- Rejeitado armazenamento persistente de tokens nesses locais.
- Proposta de renovacao centralizada via SSH com identidade
  exclusiva de manutencao e chave privada protegida na VPS.
- Agendamento e homologacao da nova arquitetura pendentes.
