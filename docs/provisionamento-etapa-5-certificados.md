# Provisionamento — etapa 5: Certificate Manager

Base: 1342447. Implementação experimental não implantada.

## Arquitetura e política

CA dedicada aos novos equipamentos, separada da CA legada do REST e
do certificado HTTPS público do Nginx. A chave privada da CA fica em
arquivo protegido 0600 acessível apenas à conta de assinatura; a
cópia pública confiável do certificado da CA será instalada em
/etc/mikrotik-manager/trust/mkm-provisioning-ca.crt.pem. Não trocar
routeros-ca.crt.pem nem Nginx. O signer verifica fingerprint SHA-256
da CA, cadeia autoassinada, validade suficiente e permissões dos
arquivos/ancestrais; recusa symlinks. CA raiz online dedicada é escolha
inicial para laboratório/MVP, não HSM ou PKI empresarial com raiz offline.
Preparar backup cifrado, isolamento da conta e política de rotação
da CA antes de implantação. CA privada nunca no Git, PostgreSQL,
Electron, API, roteador ou logs.

MikroTik gera chave RSA local (2048/3072/4096, expoente 65537)
e CSR PKCS#10. Signer limita CSR a 8 KiB, verifica assinatura,
normaliza PEM/DER, valida chave. Prova posse da chave TLS, NÃO
identidade do equipamento ou posse da chave WG. A associação da
CSR ao equipamento ainda depende do futuro bootstrap autenticado.
OpenSSL executado sem shell, argumentos fixos, ambiente restrito,
timeout 8s por comando e temporários privados. Assinatura ignora
extensões/subject solicitados: CN e único SAN IP vêm da reserva
validada no banco, CA:FALSE, keyUsage digitalSignature/keyEncipherment,
EKU serverAuth, SHA-256, serial aleatório positivo, 90 dias.
Verifica cadeia, finalidade, SAN e chave pública após emissão.
Somente CA dedicada; não aceitar CA arbitrária por requisição.
CSR/chave privada do cliente não são armazenadas ou retornadas.

Migration 012: provisioning_certificates, FK reserva, fingerprint
SHA-256, hash CSR, hash SPKI, serial, PEM público, notBefore/notAfter,
atores e revogação. Unicidade global de CSR, chave e certificado.
Emissão requer reserva key_received, peer desired present/observed
installed e pool habilitado; não prova handshake recente. Lock
advisory transacional por reserva, auditoria no mesmo commit,
revalidação antes da inserção. Retry da mesma CSR válida retorna
mesmo certificado; CSR revogada/expirada não reemite. Renovação
com chave nova a partir de 30 dias antes do vencimento, no máximo
dois certificados não expirados/não revogados durante transição.
Revogação monotônica por ID, auditoria, sem apagar histórico.
due lista o certificado mais recente não revogado por reserva
elegível que está vencido ou vence em até 30 dias. Ainda não há
scheduler de renovação, entrega, confirmação de instalação ou
revogação automática do antigo; são etapas posteriores.

## Execução

scripts/certificate-manager.js: contrato local, confiável e opt-in,
não endpoint HTTP. Ações issue <reserva> <ator> (CSR via stdin),
revoke <reserva> <ator> <certificado>, due. Saída JSON contém
certificado público/metadados, nunca chave privada. IDs são
validados, ator deve vir de autorização confiável; não oferecer
acesso ao comando a técnicos diretamente, não conceder sudo à API.
Role SQL mkm_certificate_manager separada: SELECT somente dados
de reserva/peer/pool e certificados, INSERT certificados e auditoria,
UPDATE somente revogação. Script DBA após migration 012; revisar
PUBLIC/memberships/CONNECT/pg_hba. Pool próprio por socket Unix,
sem .env da API. Template desabilitado. Não instalar role ou
serviço na produção nesta rodada; futura conta Linux homônima
e autenticação peer. Signer isolado em processo separado da API,
não há socket público de assinatura. Automação de chamada/CSR
via bootstrap fica pendente.

## Revogação efetiva no monitor

Cliente isolado usa CA dedicada, TLS >=1.2, verificação padrão
de cadeia + SAN IP, mais allowlist de fingerprints ativos da
reserva vinculada. Consulta atual ao banco em cada requisição,
inclusive cliente reaproveitado. Sem certificado elegível,
certificado não listado, política indisponível ou CA inválida:
falha fechada sem fallback legado. Certificados de mesma CA/IP
mas revogados/não registrados são rejeitados antes de enviar
credenciais REST. Política não substitui CRL/OCSP para outros
consumidores, nem encerra streams existentes; revogação é efetiva
para novas requisições após leitura da política atual, com
pequena janela de corrida para requisições já em andamento.
Código ERR_TLS_MKM_* classificado como TLS pelo scheduler.
Monitor legado permanece com sua CA e fluxo original.

## Testes e limites

6 testes novos em tests/certificates/certificateManager.test.js:
OpenSSL real, extensões forjadas ignoradas, CSR adulterada/chave
fraca, proteção CA, política fail closed, transação/renovação.
Testes REST/transporte/repositório anteriores atualizados para
a política de fingerprints. Runtime ampliado aplica migrations
001–012, role real, CA e CSR descartáveis, emissão pelo serviço
restrito, TLS fim a fim, coleta CPU=7 persistida, rejeição de
renovação prematura, revogação e reemissão com nova chave,
recusa do certificado antigo mesmo assinado pela CA, revogação
do peer e restauração do remanescente. Renovação na janela é
testada por fixture temporal, não espera 60 dias reais.
CA/CSR gerados no Linux; RouterOS físico, geração/importação
de CSR no script, bootstrap/prova WG, instalação, troca de
certificado no www-ssl, recuperação de expiração, timer de
renovação e conta/serviço real permanecem pendentes.
Sem novas dependências npm. OpenSSL 3.x do sistema.
Comandos focados:
    node --test --test-concurrency=1 tests/certificates/certificateManager.test.js tests/wireguard/monitorTransport.test.js tests/integrations/routeros/routerosRestClient.test.js tests/monitoring/configuration/monitoringRepository.test.js
Esperado 28/28. Runtime separado em laboratório descartável
da etapa 4:
    bash scripts/test-wireguard-runtime.sh /tmp/mkm-runtime.XXXXXX/socket
Esperado 1/1. Não rodar no host com flag de runtime nem usar
banco operacional. Suíte completa agora 332 declarações.
Comandos de assinatura/verify OpenSSL foram exercitados
isoladamente pelo assistente (OpenSSL 3.5.5); não equivale à
execução da suíte Node ou PostgreSQL na VPS. Homologação pendente.

Referências: https://docs.openssl.org/3.0/man1/openssl-x509/
e https://manual.mikrotik.com/docs/authentication-authorization-accounting/certificates/
