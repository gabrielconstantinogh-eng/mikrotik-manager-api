# Provisionamento — etapa 8: homologação em RouterOS real

**Data:** 08/12/2026 (BRT, UTC−03:00; registros PostgreSQL em 09/12 UTC)  
**Repositório:** `mikrotik-manager-api`  
**Branch:** `feature/device-provisioning`  
**Base do laboratório:** `c6a94af730e56c42a0ed709ec1f114f16c7b22a5`  
**Resultado:** fluxo principal de provisionamento, ativação e coleta recorrente aprovado em hardware físico. Implantação definitiva, recuperação e persistência operacional ainda pendentes.

## 1. Objetivo e evidência anterior

A etapa 7 documentou 43 testes focados e um runtime integrado Linux aprovados (44/44), com PostgreSQL descartável, namespaces e fixtures de RouterOS. A etapa 8 verificou o mesmo fluxo em uma VPS com systemd, autenticação PostgreSQL peer, HTTPS público e um MikroTik físico. A evidência deste documento são as saídas de terminal apresentadas pelo desenvolvedor, e não a repetição da suíte de testes pela assistência.

## 2. Ambiente e preservação dos dados

| Componente | Legado | Laboratório |
|---|---|---|
| Código | `/opt/mikrotik-manager/api`, main `2d2fc92` | `/opt/mkm-routeros-lab`, checkout destacado da revisão acima |
| API | loopback 3000 | loopback 3001 |
| PostgreSQL 16 | main, 5432 | mkm_lab, 55432, banco `mkm_routeros_lab`, somente socket Unix |
| WireGuard VPS | wg0, UDP 51820 | mkm-hub, UDP 51821, namespace mkm-vpn |
| WireGuard roteador | wg-ubuntu, 10.10.0.2/24 | wg-mkm, 10.10.0.4/32 |
| Certificados | CA legada | CA independente em `/etc/mkm-routeros-lab` |
| Operador | contas existentes | homologacao, ID 1, allowlist exclusiva |

Equipamento: hEX lite, RouterOS 7.22.2 stable, MIPSBE, CPU de um núcleo a 850 MHz, RAM 64 MiB, armazenamento 16 MiB. Antes do teste: 26,3 MiB de RAM livre, aproximadamente 3 MiB de armazenamento livre, CPU 1%. Não havia routing rules nem marcações mark-routing. O serviço REST anterior usava www-ssl em 8443, restrito a 10.10.0.1/32.

O cadastro original `TESTE 1` (ID 1, host 10.10.0.2), criado em 29/11/2026 às 21:44 BRT, foi preservado. Backup PostgreSQL custom format de 812 KiB criado e catálogo validado com pg_restore -l em `/root/mkm-backups` antes das alterações. Não foi efetuado teste de restauração desse backup. A coleta legada foi pausada exclusivamente com `UPDATE monitoring_settings SET enabled = FALSE` para o cadastro confirmado. Não houve DELETE nem migração de histórico. O cadastro novo também tem ID 1, mas pertence a outro banco: os IDs não representam o mesmo registro.

O roteador teve a interface wg-ubuntu desativada, seu endereço removido temporariamente, www e www-ssl desativados e o certificado de www-ssl desassociado. A interface antiga, chave, peers, certificados e usuários anteriores não foram removidos pelos comandos apresentados. O ambiente de homologação permanece ativo; a retomada legada e o período sem coleta no banco antigo precisam ser tratados explicitamente. A retenção normal do banco antigo não foi desativada.

## 3. Implantação e incidentes resolvidos

1. O instalador inicial recusou o acesso da conta mkm_lab_api ao diretório trust legado após criar o clone e as contas. A segunda execução recusou o clone existente. A tentativa de criar operador nesse estado falhou com MODULE_NOT_FOUND.
2. O instalador de retomada reaproveitou o clone e contas, instalou 93 dependências, confirmou Argon2, corrigiu legibilidade do código e manteve os segredos privados. O aviso npm de install-scripts não impediu o teste Argon2. Não foi atualizado o npm.
3. Criou-se o cluster separado, com listen_addresses vazio, max_connections 40, shared_buffers 64 MB, HBA peer restrito, migrations 001–015, roles dos workers e pool contendo apenas 10.10.0.4/32. As cinco identidades Linux/DB foram verificadas via current_user. O arquivo .env da API foi mantido com modo 0400 e sem acesso pelo broker.
4. Foram geradas a chave do hub e CA RSA 3072 independente (validade configurada de 730 dias). A CA pública gerenciada foi instalada em `/etc/mkm-routeros-lab/trust/mkm-provisioning-ca.crt.pem`. Para não ampliar acesso ao trust legado, o caminho MANAGED_CA_PATH foi alterado somente no checkout do laboratório. A validação TLS não foi desabilitada.
5. As units systemd foram adaptadas aos caminhos, contas e cluster do laboratório; iniciadas sem enable. O cluster foi criado com start-conf manual. A checagem final do instalador parou no Bootstrap Proof em activating, embora a API nova já respondesse health.
6. O Bootstrap Proof acumulou pelo menos 27 reinicializações; não havia listener 8787. O diretório `/run/netns` estava root:root 0700, impedindo a conta mkm_bootstrap_proof de executar stat no namespace de referência. Foi concedido acesso de travessia pelo procedimento de correção (ACL preferencial ou modo 0711 com guardas); a saída confirma stat bem-sucedido, mas não identifica qual alternativa foi utilizada. Preservou-se a comparação dev/ino com `/proc/self/ns/net`. O catch de inicialização recebeu diagnóstico sanitizado no clone local. O reset-failed encontrou a unidade descarregada e interrompeu o bloco; o start posterior permitiu validar POST /proof com HTTP 400 para corpo vazio. Nenhum serviço legado foi reiniciado para a correção.
7. O Nginx passou a encaminhar exclusivamente a location exata `/provisioning/bootstrap/claim` para 127.0.0.1:3001 (POST, corpo até 2 KiB, access_log off). O restante permaneceu em 3000. nginx -t e reload passaram; POST vazio via HTTPS retornou 400, health original continuou online. UFW recebeu permissão IPv4 UDP 51821, mantendo 51820 e regras wg0. O operador homologacao foi criado após uma primeira tentativa rejeitada pela política de senha mínima de 12 caracteres.

As alterações locais de código e permissões não estão consolidadas na branch remota. Os instaladores e o cliente Python são utilitários de homologação, não instaladores de produção. O teste anterior em Linux executava o listener com privilégios de root e não capturou a falha de travessia do diretório por uma conta restrita.

## 4. Provisionamento real

Um cliente Python temporário em `/root/mkm-lab-onboard.py` autenticou o operador pela API loopback, chamou POST `/provisioning/bootstrap/scripts` e gravou o RSC com permissões restritivas. A reserva 1 recebeu 10.10.0.4. O script foi transferido ao roteador, após preparação do ambiente legado, e executado com `/import file-name=mkm-routeros-lab.rsc verbose=no`.

O RouterOS informou importação de um certificado e de uma chave privada, sem falhas de decriptação ou chaves sem certificado, e encerrou com:

```text
MKM: REST informado. Aguardando verificacao independente e ativacao.
Script file loaded and executed successfully
```

Não houve alteração do gerador RSC para fazer esse fluxo funcionar. O operador chamou explicitamente POST `/provisioning/bootstrap/1/activate` pelo cliente auxiliar. O status anterior era rest_reported, key_received, peer present/installed, prova e informe registrados e sessão não abortada. O resultado devolveu status active, reservation_id 1, equipment_id 1, identity LAB-MIKROTIK, primeira coleta e timestamp de ativação. Não foi necessário cadastrar manualmente peer, certificado, usuário REST ou equipamento. A chamada final de ativação é manual nesta etapa; sua execução interna é automática.

| Evento | BRT | UTC |
|---|---|---|
| Claim (inferido pela expiração de 15 min) | 23:56:15.970 | 02:56:15.970 |
| Prova WireGuard | 23:56:28.283 | 02:56:28.283 |
| Informe REST | 23:56:46.414 | 02:56:46.414 |
| Primeira coleta | 23:57:35.186 | 02:57:35.186 |
| Ativação | 23:57:35.215 | 02:57:35.215 |
| Última coleta de recursos observada | 23:59:40.444 | 02:59:40.444 |
| Última verificação bem-sucedida | 23:59:44.508 | 02:59:44.508 |

Claim até informe REST: 30,444 s; claim até ativação: 79,245 s (inclui intervenção manual); diferença entre timestamps de primeira coleta e ativação: 29 ms. Não são benchmarks generalizáveis.

## 5. Coleta recorrente e resultados

O cadastro está enabled=true e status online. O primeiro recibo de ativação permanece único. Métricas posteriores ao recibo demonstram que o Monitoring Engine assumiu a coleta sem ação adicional.

| Tipo de métrica histórica | Registros |
|---|---:|
| cpu_load | 4 |
| disk_usage | 4 |
| memory_usage | 4 |
| uptime | 4 |
| wireguard_handshake_age | 6 |
| wireguard_rx_rate | 2 |
| wireguard_tx_rate | 2 |
| **Total** | **26** |

Há seis indicadores atuais de RAM/disco em monitoring_resource_latest. Não se trata de mais seis registros históricos. Em 23:59:40.444 BRT, RAM livre 24.145.920 bytes, total 67.108.864 bytes, usada 42.962.944 bytes (64,0%); disco livre 3.145.728 bytes, total 16.777.216 bytes, usado 13.631.488 bytes (81,25%). A diferença de RAM livre em relação à medição anterior é aproximadamente 3,3 MiB, sem atribuição causal conclusiva. CPU após ativação não foi apresentada em valor numérico.

Foram descobertas 10 interfaces, todas present=true: bridge-LAN, ether1, ether2, ether3, ether4, ether5, lo, vlan1, wg-mkm e wg-ubuntu. Running=true para bridge-LAN, ether1, ether5, lo e wg-mkm; false para as demais. A interface legada permaneceu cadastrada no roteador, desativada. Não foi demonstrado monitoramento de links WAN classificados ou alertas de incidente nesta rodada.

Handshake do hub registrado em 08/12/2026 23:58:31 BRT (epoch 1796785111). Contadores observados no hub: RX 92.140 bytes, TX 63.408 bytes. Os contadores são cumulativos e não representam uma taxa de tráfego. A chave pública do peer não precisa ser reproduzida no diário.

## 6. Conclusão, limites e continuidade

**Aprovado:** caminho feliz completo do backend em RouterOS físico, claim HTTPS, peer real, prova do túnel, emissão/importação TLS, acesso REST autenticado, ativação transacional, primeira coleta, descoberta de interfaces e métricas recorrentes de recursos e WireGuard. A validação é de um único hEX lite e de poucos minutos de observação.

**Pendente antes de produção:**

- Consolidar correção de acesso ao namespace com privilégio mínimo e mecanismo persistente; manter comparação do namespace, registrar erros sanitizados e testar com usuário systemd real. Tornar a configuração de CA gerenciada portátil, preservando TLS e defaults legados. Não publicar os caminhos específicos do laboratório como default de produção.
- Validar recuperação e reinício dos serviços/host: cluster manual, units iniciadas sem enable, permissões sob /run voláteis. Não reiniciar a VPS durante a observação sem plano de recuperação.
- Remover os RSC temporários da VPS, notebook e RouterOS depois da ativação; eles contêm segredos mesmo com tokens consumidos. Não fazer commit de RSC, .env, chaves privadas, dumps ou credenciais.
- Validar falha parcial e rollback em hardware, limpeza de objetos gerenciados, revogação/desprovisionamento e renovação de certificados. O endpoint abort não é um desprovisionador de equipamento já ativo.
- Preservar e planejar adoção do cadastro histórico: definir migração ou retorno ao legado sem exclusões, mantendo IDs e relacionamentos. Backup de banco antigo não substitui backup do estado novo. Verificar política de retenção se a preservação precisar ser indefinida.
- Adaptar assistente Electron e diagnósticos ao transporte isolado; implementar gateway administrativo WinBox/SSH. Não há acesso administrativo pelo novo túnel demonstrado nesta rodada.

Nenhum merge em main nesta etapa. Recomenda-se commit documental separado de alterações de runtime e dos testes de recuperação. A etapa 8 valida o fluxo principal; não equivale à homologação completa para produção.
