# Etapa 9.6 — matrícula SSH automática (staging)

Base: API `b3d4748c4e979811f8d9fe2c74614134df495aef`. Migration 028.

## Fluxo

1. Com a flag `MKM_ENROLLMENT_ENABLED=1` na API e entrega REST habilitada, o novo .rsc inclui a matrícula. Com a flag ausente, o fluxo anterior não muda.
2. Após prova WireGuard e instalação TLS, antes do REST report, o roteador chama `/maintenance-key` no listener interno (10.10.0.1:8787). O listener precisa da mesma flag. A função SQL valida IP de origem real, hash da prova, sessão válida e peer instalado. Não existe rota pública nova.
3. O executor dedicado gera chave Ed25519 por reserva, publica apenas chave pública e mantém a privada em diretório root-owned, 0440 para o grupo de manutenção. Chave existente nunca é substituída; recuperação usa a mesma chave. A API e o PostgreSQL não recebem a chave privada.
4. O script importa a chave pública no usuário `mkm-maintenance` e permite SSH exclusivamente a partir do hub, sem login por senha ou encaminhamento. Reusa o grupo read,ssh,write,ftp homologado; write/ftp são permissões amplas, necessárias ao mecanismo atual de renovação, não uma conta de administração geral. Recusa SSH ativo, grupo/usuário ou regras de manutenção preexistentes e host key não RSA. Não regenera a chave do servidor.
5. Após ativação REST, o executor confirma que o peer detém o /32 exclusivo no hub autenticado. Obtém a chave RSA de host apenas nesse túnel e fixa-a antes da autenticação SSH. Compara a identidade retornada com o recibo REST. A confiança inicial deriva do WireGuard, não de confirmação humana independente. Não aceita troca automática do pin. Lock global do agente e lock por reserva serializam com isolamento. A função SQL revalida a elegibilidade e grava pin e credencial de renovação SSH atomicamente.
6. O endpoint existente de readiness informa `ssh_enrolled` somente após os dois registros. Agendadores globais existentes passam a selecionar essa reserva quando implantados.

## Reutilização e limites

- Fingerprint de host revogado pode ser reutilizado no mesmo roteador reprovisionado; índice parcial impede duplicidade ativa. Chave de cliente exclusiva por reserva.
- O serviço de manutenção exige chave privada root-owned, portanto a primeira versão tem um executor local root com capacidades limitadas; comandos SSH remotos são executados como `mkm_maintenance`. Exige role PostgreSQL dedicada e autenticação peer mapeada, sem superusuário de banco. Implantação systemd e permissões devem ser revisadas no laboratório.
- Não habilitar a flag na API antes de o listener e executor estarem prontos. O serviço, role e timer são templates; este instalador de testes não os instala.
- Migração não matricula automaticamente LAB-ELECTRON (#2) já ativo. Reprovisionamento físico ou matrícula assistida posterior. Limpeza do SSH antigo pode exigir desabilitar o serviço localmente caso não tenha sido criado pela versão automática. O gerador novo desabilita o serviço associado a usuário marcado da reserva, se não houver divergência de porta/endereço.
- Falha durante importação interrompe o provisionamento; não reimporte às cegas. Após sucesso, descarte .rsc, que contém credenciais. A primeira versão mantém os arquivos privados de reservas revogadas em quarentena no disco; revogação no banco e remoção de peer impedem uso normal, mas falta implementar expurgo seguro desses arquivos e temporários abandonados.
- Identidade SSH igual à identidade REST é verificação adicional e não prova serial físico. A verificação primária é a associação autenticada do WireGuard. Apenas o executor confiável pode atestar.
- Testes locais do contrato e teste em banco descartável não substituem importação RouterOS e SSH real, revisão de isolamento, permissões systemd, e renovação real. Produção permanece intacta.

## Resultados da homologacao

- 49 testes Node.js aprovados, sem falhas.
- Migrations 001 a 028 validadas em PostgreSQL descartavel.
- MAINTENANCE_ENROLLMENT_POSTGRES_OK.
- Homologacao fisica RouterOS ainda pendente.

## Correcao apos homologacao fisica: servico OpenSSH separado

Na reserva 3, a chave Ed25519 foi criada, mas a transicao de UID retornou EPERM. O diagnostico confirmou setresuid negado, CAP_SETUID ausente no conjunto efetivo e leitura da chave com User=mkm_maintenance diretamente pelo systemd. A tentativa setpriv tambem foi recusada. Nao se relaxa o sandbox.

O executor root restrito conserva os locks PostgreSQL, a inspeção do peer, a geracao e a escrita dos arquivos protegidos. Um socket Unix root:root 0600, ativado pelo systemd, delega somente derive, scan e probe a uma unit com User=mkm_maintenance, nenhuma capability, NoNewPrivileges, namespace gerenciado, filesystem protegido e socket PostgreSQL inacessivel. O fingerprint e persistido pelo escritor antes da autenticacao e nunca substituido automaticamente. O protocolo nao aceita comandos, caminhos, portas ou hosts arbitrarios. Logs de retry registram somente etapa e codigo limitado. Nao ha nova migration. A reserva 3 expirada deve ser encerrada pelo ciclo de vida existente, com verificacao real do kernel antes de liberar o IP; a limpeza fisica deve ser executada localmente. A homologacao completa de autenticacao SSH e renovacao TLS permanece pendente.

## Homologacao fisica definitiva — 10/12/2026

### Matricula SSH automatica

- Equipamento: MikroTik hEX lite, RouterOS 7.22.2.
- LAB-FINAL, reserva 4, equipamento 3, IP 10.10.0.4.
- Reutilizacao de IP apos exclusao e isolamento confirmados.
- Corrigida a transicao de privilegios bloqueada pelo systemd.
- Separacao entre gerador de chaves e verificador SSH.
- Comunicacao por socket Unix privado.
- OpenSSH executado diretamente como mkm_maintenance.
- Nenhuma capacidade elevada no verificador.
- 12 testes de regressao aprovados, zero falhas.
- Provisionamento, ativacao e matricula confirmados pelo Electron.

### Renovacao automatica TLS

- Homologacao antecipada e restrita a reserva 4.
- Planejamento global: renovacao 2.
- CSR gerada automaticamente via SSH.
- Certificado anterior: 5.
- Novo certificado: 6.
- Emissao: 2026-12-10 04:35:41 UTC.
- Confirmacao: 2026-12-10 04:36:30 UTC.
- Certificado anterior revogado apos verificacao independente.
- Novo fingerprint TLS confirmado no equipamento real.
- Monitoramento online apos a troca.
- Ultima coleta confirmada: 2026-12-10 04:36:40 UTC.
- Journal temporario removido.
- Politica normal de renovacao de 30 dias restaurada.
- Agendadores globais ativos.
- Duracao da homologacao: 1 minuto e 38 segundos.
- Nenhuma intervencao manual no RouterOS durante a renovacao.

RESULTADO: HOMOLOGADO EM EQUIPAMENTO FISICO.

### Pendencias

- Expurgo automatico dos arquivos de chaves SSH revogadas.
- Atualizacao automatica dos estados de desprovisionamento na UI.
- Melhorar a identificacao de erros REST e SSH no bootstrap.
- Revisao final para merge e futura implantacao em producao.
