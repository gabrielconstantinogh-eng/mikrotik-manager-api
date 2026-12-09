# Etapa 8C.1D — confirmação independente da renovação

Migration 021, módulo interno opt-in: o verificador usa o mesmo transporte isolado e CA gerenciada do monitor, mas aceita exclusivamente o fingerprint recém-emitido para o job. Consulta identidade e CPU REST em conexões TLS novas; nenhuma chamada de escrita ou confiança no relato do roteador. Candidato é reconsultado para cada requisição. Senha decifrada apenas no processo confiável que já dispõe da chave de criptografia dos equipamentos. Não logar candidato (inclui credencial cifrada), corpo ou exceções de rede. Não há endpoint HTTP, timer, instalação de serviço ou conexão real nesta entrega.

A confirmação revalida snapshot de IDs, destino, fingerprints, credenciais cifradas, validade e estado sob lock advisory e locks de linhas, aceita observação iniciada há no máximo 30 segundos, e revoga apenas o certificado anterior no mesmo commit que confirmed_at e auditoria. O snapshot SHA-256 é controle de concorrência, não prova criptográfica de observação. O principal SQL autorizado é confiável e só pode chamar confirmação depois da verificação; não conceder a listener, signer, broker ou cliente desktop. Role NOLOGIN sem membership automático, futura implantação deve definir identidade confiável e privilégios de forma explícita. Recibo original de ativação permanece imutável. A confirmação não modifica estado de monitoramento nem apaga certificados ou chaves do RouterOS. Resultado duplicado no SQL é idempotente; uma nova chamada do módulo após conclusão devolve not_ready, não revoga novamente. A verificação pode falhar sem revogar se o certificado novo não estiver ativo. Depois do commit não retornar ao certificado revogado.

Não há garantia contra mudança no roteador entre a última verificação e o commit; operacionalmente não realizar troca concorrente e conservar acesso local. A revogação aplica-se a novas conexões do monitor, não a consumidores externos nem a streams já estabelecidos. Testes unitários com cliente injetado e regressão TLS real anterior; SQL usa fixtures sintéticas, não demonstra assinatura e confirmação integradas nem concorrência multi-sessão. Ainda falta validar staging e troca no RouterOS físico, política de rollback antes do commit, limpeza local e armazenamento seguro de credenciais/agendamento permanente. Não habilitar automação nem aplicar no lab ativo.

## Homologacao — 09/12/2026

- 54 testes Node.js aprovados, zero falhas.
- Duracao: 5516,543183 ms.
- PostgreSQL 16: RENEWAL_CONFIRMATION_POSTGRES_OK.
- Migrations 001 a 021 aplicadas em banco descartavel.
- Confirmacao, revalidacao e revogacao transacional validadas.
- Nenhuma alteracao no laboratorio ativo.
- Verificacao e troca do certificado em RouterOS fisico pendentes.
