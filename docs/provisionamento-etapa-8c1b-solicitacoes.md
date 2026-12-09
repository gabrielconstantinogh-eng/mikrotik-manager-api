# Provisionamento — etapa 8C.1B.1: credencial e fila de CSR

Incremento interno após planejamento 016. Sem endpoint, timer, deploy, assinatura, revogação ou alteração no RouterOS. A migration 017 é aditiva. A função SQL é um contrato interno para futuro listener isolado; o IP deve vir do socket real dentro do namespace, nunca de headers ou corpo. O listener não foi implementado nesta rodada.

- Credencial aleatória de 256 bits, base64url canônica, nova por reserva ativada. Hash SHA-256 com domínio próprio, distinto do bootstrap. A tabela contém somente hash e metadados de revogação; não reutilizar o token de bootstrap. Cadastro/rotação ainda são operações confiáveis do DBA, sem API nem mecanismo de instalação; a função JS de geração retorna segredo apenas ao futuro instalador confiável. Não registrar token em logs ou argumentos de shell. Rotação automatizada e entrega inicial segura ainda pendentes.
- Descoberta autenticada retorna idle, csr_required ou pending. Submissão exige ID exato da intenção, CSR canônica com limite e digest DER, mesma reserva, IP, credencial e estado elegível. Uma CSR por intenção; repetição idêntica é idempotente, substituição ou duplicata global recusada. Auditoria transacional sem CSR/token. CSR é material público; assinatura e prova de posse TLS ainda precisam ser verificadas pelo signer.
- Mesmo advisory lock por reserva da etapa 016; lock da credencial serializa com alteração de hash/revogação. A elegibilidade é snapshot e deve ser revalidada no futuro antes de emissão e entrega. Não é autorização definitiva para assinar. Uma intenção/CSR que perde elegibilidade deixa de ser acessível; recuperação de expiração, reintentos, falhas permanentes e cancelamento serão projetados com o signer.
- Role futura mkm_certificate_renewal recebe somente EXECUTE da função SECURITY DEFINER, sem leitura direta de hashes, CSR, credenciais REST, usuários ou certificados. Sem acesso a planejamento ou assinatura. Instalação e autenticação peer Linux/PostgreSQL ainda pendentes. JS desabilitado por padrão; nenhuma integração no processo ativo. Não chamar com origem HTTP não autenticada. Não usar HTTP público nem aceitar IP fornecido pelo cliente; revisar rate limit e transporte antes da exposição.
- Próximo incremento: emissão atômica com vínculo entre CSR e certificado, recuperação de assinatura interrompida, entrega/polling pós-emissão sem depender da view de elegibilidade de certificado único, confirmação independente e revogação segura. Não alterar conta mkm-monitor nem recibo original. Nenhuma mudança de relógio ou validade operacional.

Testes: quatro testes unitários novos e regressões do planejador, signer e transporte; fixture SQL descartável valida descoberta, vínculo, idempotência, conflito, revogação/rotação de credencial, peer revogado, grants e auditoria. A fixture usa CSR sintética, não substitui verificação criptográfica do signer; não testa concorrência real, HTTP ou hardware. Resultados a registrar após execução.

## Homologacao — 09/12/2026

- 30 testes Node.js aprovados, zero falhas.
- Duracao: 3621,60833 ms.
- PostgreSQL 16: RENEWAL_REQUESTS_POSTGRES_OK.
- Migrations 001 a 017 aplicadas em banco descartavel.
- Autenticacao, idempotencia, revogacao e permissoes validadas.
- Nenhuma alteracao no laboratorio ativo.
