# Provisionamento — etapa 6B: entrega de certificado e REST

Base: bdc0b3a, etapa 6A homologada em Linux. Implementação experimental.
Não implantar na produção. Não é ativação final.

## Fluxo implementado
Com MKM_BOOTSTRAP_DELIVERY_ENABLED=1 na API, o operador recebe um
script 6B em vez do script 6A. O gerador cria senha exclusiva
mkm-monitor (256 bits base64url) e passphrase independente para a
chave RSA local. Senha cifrada AES-256-GCM pelo serviço existente,
na mesma transação da reserva, em provisioning_bootstrap_credentials.
Não retorna senha como campo avulso: ela integra o script, que deve
ser tratado como credencial. Nunca registrar script, copiar para Git
ou compartilhar. Não há credencial de administração WinBox/SSH nesta fase.
Falha de gravação da senha desfaz a reserva. A API usa sua chave de
criptografia existente; listener/assinador não a recebem.

Após claim e prova pelo túnel, RouterOS gera RSA 2048 e CSR local.
O arquivo da chave privada fica cifrado no roteador; somente CSR
pública segue no POST /certificate via WireGuard. Listener exige
origem real, hash da prova, sessão comprovada dentro do prazo,
peer presente/instalado, pool habilitado, credencial pendente e
ausência de vínculo de equipamento. Não autoriza por XFF.
Primeira CSR fica vinculada; repetição canônica da mesma CSR retorna
pending ou certificate_ready; outra CSR retorna 409. Assinatura
continua com Certificate Manager separado, que verifica PKCS#10,
SAN IP reservado, CA:FALSE, usos e validade conforme etapa 5.
Não copiar extensões da CSR. A chave da CA não está no listener/API.

Migration 014: tabela de credenciais cifradas e fila de CSR pública,
hash único, referência ao certificado, até três tentativas,
rejeição e informe de instalação. Funções SECURITY DEFINER com
search_path fixo e EXECUTE público revogado. Role mkm_bootstrap_proof
ganha somente EXECUTE de entrega/informe; mkm_certificate_manager
ganha EXECUTE de listagem limitada e registro de resultado. Sem
SELECT direto de credenciais. SQL valida o certificado vinculado
à reserva e hash da CSR, validade/revogação antes de devolver.
Repetir entrega não emite novamente; worker reaproveita a
idempotência do signer se cair entre assinatura e resultado.
Se abortar/expirar durante assinatura, emissão pode ter sido
gravada, mas resultado não é entregue e peer será removido.
Revisar revogação/limpeza do certificado órfão na ativação final.
Worker limita lote a quatro, registra contadores sem payloads,
rejeita erros permanentes e permite até três tentativas para
transientes. Exclusão local via flock e systemd oneshot; não
é fila distribuída com lease entre hosts. Templates de service
e timer de cinco segundos, conta mkm_certificate_manager,
socket DB, PrivateNetwork, sem capabilities. Não instalados.
Role SQL após migration 014 e roles anteriores.
API e listener têm flag de entrega separada, desabilitada no
exemplo. Monitor continua usando CA dedicada da etapa 5. A
consulta de status agora exige migration 014 mesmo no modo 6A.

## Script conservador — revisão obrigatória no RouterOS
Mantém preflight da etapa 6A, recusa www ou www-ssl habilitados,
certificado web preexistente, serviço ativo em 8443, usuário/grupo,
certificado/arquivos próprios preexistentes. Em RouterOS existe
um único www-ssl compartilhado com WebFig: não modificar um
serviço ativo de cliente. Equipamentos com www habilitado
(inclusive configurações padrão), ou sobreposição 10.10.0.0/24,
necessitam revisão manual; não desabilitar automaticamente.
Gera CSR com /certificate create-certificate-request, mantém
key PEM cifrado local, recebe leaf pelo túnel, importa leaf e
chave, verifica fingerprint e flag private-key, remove os três
arquivos temporários próprios após importação bem-sucedida.
Não instala CA privada nem exporta chave para o backend.
Cria usuário/grupo novos mkm-monitor com read,test,api,rest-api,
demais políticas explicitamente negadas; test é necessário para
ping do coletor e não é estritamente só leitura. Limita usuário
e www-ssl a origem 10.10.0.1/32; porta 8443/TLS 1.2, regras
input específicas ao wg-mkm, bloqueio da porta fora do túnel,
ICMP do hub. Não libera SSH/WinBox ainda. Não mexe em NAT,
default route, DHCP, LAN ou VLAN. Configurar serviço desabilitado
é alteração intencional, não restaura todas as propriedades em
falha. Erro no trecho de entrega desabilita interface, serviço
e usuário próprios se criados e identificados; objetos/arquivos
podem ficar, requer revisão local e abort pelo operador. Não
executar simultaneamente outras alterações administrativas.
Reexecução recusa sobreposição. Compatibilidade de sintaxe,
nome do arquivo CSR, import e flags exige CHR/RouterOS 7.20+
real; testes Node de conteúdo não interpretam RouterOS.
Referências oficiais:
https://manual.mikrotik.com/docs/authentication-authorization-accounting/certificates/
https://manual.mikrotik.com/docs/developer-guides/rest-api/
https://manual.mikrotik.com/docs/system-information-and-utilities/files/
https://manual.mikrotik.com/docs/authentication-authorization-accounting/user/

POST /rest-report envia fingerprint pelo túnel e marca
rest_reported. Isso é informe do cliente, não prova independente
de TLS/REST, primeira coleta ou ativação. Nenhum equipamento
é criado automaticamente. Status: csr_pending, certificate_ready,
csr_rejected, rest_reported; não é disponibilidade online. Nova
expiração retira peers 6B não vinculados inclusive comprovados
após 15 min de claim, sem reciclar endereço; 6A antiga mantém
regra anterior. Worker/agent precisam executar. Cadastro pendente
futuro deve coordenar trava de sessão e prova independente antes
do vínculo; definir como transportar credencial cifrada, concluir
auditoria, revogar órfãos e impedir corridas com abort/expiração.
Não criar vínculo manual em produção para contornar a expiração.

## Homologação
7 novos testes em tests/bootstrap/certificateDelivery.test.js:
geração, criptografia, atomicidade, entrega, worker e rotas.
8 testes Bootstrap 6A e 6 Certificate Manager preservados.
Runtime ampliado aplica migrations 001–014, roles, cria reserva e
senha AES real, prova dois peers, rejeita CSR de peer errado e
antes de prova, enfileira CSR real, executa CLI signer com role
restrita, devolve certificado idempotente, nega CSR diferente e
fingerprint errado, confirma informe sem cadastro. Stub HTTPS
Linux usa certificado entregue e senha cifrada recuperada pelo
monitor. Vínculo lab-only inserido pelo teste depois do informe,
para reutilizar a coleta existente, verifica métrica 7, revogação,
restauração e expiração inclusive de peer comprovado 6B.
Não comprova RouterOS, HTTPS público inicial, ativação final,
systemd/peer auth real, renovação automática ou desempenho.
Arquivos JS alterados verificados por análise sintática (V8).
Testes Node/PostgreSQL ainda não executados nesta revisão pelo assistente.
Sem novas dependências.
Comando focado: node --test --test-concurrency=1 tests/bootstrap/bootstrap.test.js tests/bootstrap/certificateDelivery.test.js tests/certificates/certificateManager.test.js
Esperado 21/21, depois runtime isolado com PostgreSQL descartável
conforme etapas anteriores (1/1). Suíte completa 347 declarações.

## Homologação do laboratório — 08/12/2026 (BRT)

Revisão d575b2c executada pelo desenvolvedor na VPS em worktree
descartável, PostgreSQL 16 em Docker sem rede, socket Unix e
namespaces isolados.

| Indicador | Testes focados | Runtime integrado |
|---|---:|---:|
| Testes | 21 | 1 |
| Aprovados | 21 | 1 |
| Falhas | 0 | 0 |
| Cancelados | 0 | 0 |
| Ignorados | 0 | 0 |
| Duração (ms) | 2916,552154 | 30242,655961 |

22/22 aprovados nesta rodada: oito testes Bootstrap, sete de
entrega e seis Certificate Manager, mais runtime integrado
(30080,010767 ms de teste). Suíte integral de 347 declarações
não executada nesta rodada.

Marcadores confirmaram migrations 001–014, roles, claim e
instalação de dois peers, handshakes, prova e retry, negação
de outro peer/token incorreto, isolamento, fila CSR, assinatura
por worker separado, entrega idempotente, informe REST sem
ativação automática, TLS, coleta, revogação, recuperação e
expiração. O teste usa credencial aleatória cifrada pelo
Provisioning Engine e vínculo interno criado exclusivamente
no laboratório para verificar a coleta existente.

Cinco mensagens ping "Destination address required" precederam
a confirmação de conectividade, como nas rodadas anteriores.
Compatíveis com aprendizado inicial de endpoint, sem atribuição
individual comprovada. Aviso npm sobre scripts argon2 não
impediu aprovação; autenticação operacional da API não testada.
Rotina de limpeza alcançada, 39s informados no terminal;
limpeza e saúde operacional não verificadas independentemente.

Etapa 6B homologada no escopo do backend e laboratório Linux.
Não comprova execução da sintaxe do script em RouterOS real,
importação da chave no MikroTik, comportamento do www-ssl,
HTTPS público inicial, serviços systemd efetivos, peer auth
operacional, ativação automática ou renovação instalada.
Nenhuma implantação operacional nesta rodada.

Próximo marco recomendado: preparar a ativação definitiva
com verificação independente TLS/REST antes de criar vínculo,
primeira coleta, transação e concorrência com abort/expiração,
e homologar o script em RouterOS isolado antes de disponibilizar
o assistente Electron para uso real. A sequência pode ser
ajustada sem alterar o objetivo do roadmap.
