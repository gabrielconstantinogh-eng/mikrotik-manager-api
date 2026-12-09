# 8C.1E — orquestração central da renovação SSH

Consome a migration 023 sem novo DDL. Worker one-shot por reserva, sem acesso à chave CA, credenciais REST, token HTTP ou comandos fornecidos externamente. Usa lookup autorizado, pin SSH e contratos fixos, revalida job e destino antes de cada conexão. Submissão usa CSR pública canônica e hash SHA256. Assinatura continua no Certificate Manager, confirmação no verifier. Certificado entregue deve passar validação X509, fingerprint, SAN IP e assinatura pela CA pública configurada pelo operador. A importação exige fingerprint exato, chave privada associada e trusted=no; nenhum arquivo de chave TLS sai do roteador. Switch opt-in separado, idempotente, não altera outros serviços ou revoga o antigo.

Journal 0600 por reserva/job em StateDirectory 0700 do systemd, com passphrase aleatória, identidade do alvo, fingerprint anterior, CSR pública e hash. Escrita por arquivo temporário + fsync + publicação atômica; antes de gerar grava generating; antes de submeter grava prepared. Estado generating em retomada só tenta ler material completo do mesmo job; se não existir ou estiver parcial, falha fechada e exige revisão administrativa, nunca gera outra chave às cegas. Arquivos por job em flash/ quando presente, nomes globais do RouterOS usados apenas durante criação; exclusão de objetos externos/concor­rência operacional exigida. Importação retomável quando certificado já existe com fingerprint exato; limpeza somente de objetos do job após vínculo da chave. Se journal perdido, job pendente não é reaproveitado automaticamente. Nunca restaurar certificado anterior sem conferir commit da confirmação. Retenção/limpeza segura dos journals após confirmação, tratamento de rejeição e remoção de artefatos parciais ainda pendentes. Não apagar journal de job ativo. Backups desses journals são sensíveis; proteção do host e retenção devem ser definidas antes de produção.

Serviço de exemplo usa mkm_maintenance, namespace dedicado, flock por reserva, StateDirectory e flags desligadas por padrão. Não conceder escrita remota nem instalar/habilitar o serviço neste incremento. Operações de certificado concorrentes fora do agente não são controladas pelo flock. Uma sessão SSH em andamento não é revogada atomicamente por mudança no banco. A passphrase segue em RemoteCommand por arquivo temporário privado (não argv), mas sua possível exposição em logs/jobs/history do RouterOS ainda precisa de teste canário; arquivos cifrados no roteador são legíveis ao monitor. Não executar com CA real antes de validar essa fronteira e a política de permissões. A CA pública deve ser arquivo de confiança administrado por root. Nenhum agendamento ou confirmação automática implementado neste incremento.

Testes usam mocks de SSH e SQL, journal em disco e uma cadeia X509 descartável; não demonstram sintaxe/semântica do RouterOS 7.22.2 para o novo fluxo com arquivos por job, nem durabilidade em corte de energia. Homologar em hardware real após revisão das credenciais. O teste de certificado não é uma prova de vinculação CSR/chave física; a assinatura verifica a CSR no assinador, a importação verifica chave associada no RouterOS e o verificador REST comprova posse depois da troca.

## Homologacao — 09/12/2026

- 28 testes Node.js aprovados, zero falhas.
- Duracao: 1087,934706 ms.
- Persistencia e retomada do journal validadas.
- Validacao X509 e troca opt-in aprovadas em testes.
- Nenhuma alteracao no laboratorio ativo.
- Homologacao integrada e agendamento pendentes.
