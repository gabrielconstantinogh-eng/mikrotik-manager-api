# Provisionamento — etapa 7: Activation Service

Base 41b1701, etapa 6B homologada no laboratório. Não implantado.

## Contrato e fluxo
POST /provisioning/bootstrap/:id/activate, somente operador autenticado
com sessão revogável e allowlist existente. MKM_ACTIVATION_ENABLED=1
na API e no Monitor Transport; ambos desabilitados no exemplo.
Requer migrations 001–015 e role adicional. Não recebe IP, porta,
senha ou fingerprint do solicitante; somente ID da reserva. A futura
interface Electron chamará esse endpoint quando status rest_reported,
com retry controlado. Nesta etapa o gatilho é POST explícito do
operador, não timer autônomo. O fluxo após a chamada é automático.

O serviço exige reserva key_received, prova WG, informe REST,
sessão não abortada/dentro do prazo, CSR não rejeitada, certificado
exato da CSR ativo, peer desejado presente/observado instalado,
pool habilitado e credencial cifrada pendente. Não confunde informe
do roteador com verificação real. Usa socket Unix existente com
protocolo MKMA1 <reservation_id> <IPv4> (MKM1 permanece por equipment_id).
Broker autoriza somente destino de reserva elegível via função SQL
SECURITY DEFINER, EXECUTE público revogado e grant restrito. Não
recebe senhas nem chave CA, não muda porta TCP 8443 nem firewall.
O grupo local do broker é fronteira de confiança, não autorização
HTTP por usuário no TCP; modo novo explicitamente opt-in.

API decifra a credencial com a chave já existente, verifica a CA
dedicada, SAN IP e fingerprint do certificado entregue com política
atual consultada a cada request. Consulta identidade e recursos
REST, exige identidade não vazia e CPU válida 0–100. Usa normalização
e persistência do coletor existente. A comunicação TLS autenticada
pelo namespace comprova acesso pelo túnel naquele momento, não
identidade física/número de série nem disponibilidade permanente.
Sem ping separado obrigatório. Falhas de verificação retornam 502
sanitizado, sem credenciais ou resposta bruta. Sessão incompleta
retorna 409, limite quatro operações em paralelo por processo, mesma
reserva coalescida localmente, rate limit 10/min por operador.

## Atomicidade
Sem transação aberta durante rede. Após amostra, inicia transação
READ COMMITTED, lock_timeout 5s, trava tabela equipments no mesmo
modo/ordem da reserva, depois sessão FOR UPDATE. Reconsulta recibo
e elegibilidade em instrução nova, locks compartilhados nas linhas
de reserva, peer, pool, credencial, CSR e certificado. Exige o
mesmo IP, usuário, certificado, fingerprint e conteúdo cifrado,
amostra com idade máxima de 30s. Grava equipment (username managed,
sem senha administrativa), monitoring_settings habilitado, status
online, métricas históricas e recursos atuais, recibo, auditoria;
remove credencial temporária. COMMIT único; falha desfaz tudo.
Migration 015 cria provisioning_activations com vínculo único
reserva/equipment, certificado, identidade, primeira coleta, ator
e data. Recibo preservado, retry devolve mesmo ID sem nova coleta.
Concorrência entre instâncias é serializada no commit; poderá
repetir probes, mas não criar segundo equipamento/recibo.
Abort passa a travar sessão e reconsultar vínculo em instrução
nova; expiração usa SKIP LOCKED e revalida no UPDATE. Se ativação
concluir primeiro, abort/expire não remove peer ativo; se abort/
expire vencer, revalidação impede commit. Revogação de peer ou
certificado após ativação continua possível e não apaga recibo;
status active significa ciclo de provisionamento concluído,
não estado online. Requisições já abertas não são revogadas
ativamente. Sessão antiga expirada não é reutilizada.

## Compatibilidade
Equipamento gerenciado retorna transport: isolated e
administrativeAccess: false. Endpoint legado /credentials recusa
com 409, não fornece credencial REST ao WinBox. Atualização
administrativa e exclusão comuns bloqueadas; FK RESTRICT do
recibo impede exclusão direta. Alterar nome/descrição/favorito
continua possível. Não há gateway WinBox/SSH nem desprovisionamento
completo nesta etapa. Desktop antigo ainda pode tentar diagnóstico
local pelo IP, que se sobrepõe ao prefixo antigo: NÃO implantar
até ajustar UI, origem de diagnóstico e gateway. Não gerar senha
administrativa fictícia nem conceder acesso write ao monitor.
Limpeza/revogação de certificados órfãos e renovação operacional
continuam pendentes. Migração 015 necessária para status e modo novo.
Sem alteração de script RouterOS, firewall, hub, CA ou branch main.

## Homologação proposta
6 novos testes em tests/bootstrap/activation.test.js: fluxo
transacional, falhas de verificação, revalidação/rollback, concorrência,
protocolo, autorização HTTP. Regressões Bootstrap 8, entrega 7,
Certificate Manager 6, Monitor Transport 5, coletor recursos.
Runtime aplica migrations 001–015 e roles, mantém fixture 6B,
elimina vínculo SQL manual anterior. Usa broker real, verifica
negação antes de informe, reserva/IP incompatível, TLS CA inválida,
senha incorreta, falha deliberada de persistência, duas instâncias
concorrentes, recibo e auditoria únicos, primeira métrica CPU=7,
status online, transferência cifrada, bloqueio de abort/expiração
após ativação, coleta subsequente, revogação e expiração do outro
peer. PostgreSQL descartável, processos Linux simulam RouterOS,
não systemd ou peer auth operacional. Não verifica execução do
script no MikroTik físico. Os arquivos JS alterados foram validados
sintaticamente, testes Node/PostgreSQL ainda não executados pelo
assistente. Sem nova dependência NPM.

Reprovação explícita de corpo não vazio na rota de ativação e de
replay da prova após recibo ativo. Testes focados: activation.test.js,
bootstrap.test.js, certificateDelivery.test.js, certificateManager.test.js,
monitorTransport.test.js, routerosRestClient.test.js e resourceCollector.test.js.
Suíte integral estimada 353 declarações; runtime ampliado separado.
