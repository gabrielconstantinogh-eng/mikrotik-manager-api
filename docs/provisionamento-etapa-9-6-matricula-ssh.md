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
