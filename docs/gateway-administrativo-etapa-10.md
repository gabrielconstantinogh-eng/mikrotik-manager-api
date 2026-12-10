# Etapa 10.1 — Fundação do gateway administrativo

Incremento após o merge 6827b1c. Apenas plano de controle, sem exposição de portas,
mudanças no RouterOS, serviço gateway ou rotas HTTP. Nenhuma implantação automática.

- Migration 030: allowlist de operadores inicialmente vazia; validação conjunta do usuário,
  sessão autenticada, equipamento ativo, reserva, pool e estado observado do peer.
- Destino fixo por protocolo (8291 WinBox / 22 SSH), derivado exclusivamente da reserva.
  SSH exige fingerprint de host cadastrado; nenhuma chave privada de manutenção é lida.
- Ticket aleatório de 256 bits; somente SHA-256 persistido, validade 60 s, resgate único
  e vinculado à sessão original. Bloqueio por reserva compartilhado com o ciclo de vida.
- Duração máxima inicial de 8 h. Recibos de emissão, resgate e encerramento, sem segredos.
  O estado live revalida autorização; desprovisionamento pendente já impede novos resgates.
- Funções SECURITY DEFINER revogadas de PUBLIC. Futuras grants separadas para API e
  transporte; nenhum acesso concedido nesta migration. Tabelas não são expostas.
- Recibos conservam IDs históricos sem impedir purga de inventário ou sessões de autenticação.

## Testes

```bash
node --test tests/gateway/*.test.js
bash tests/gateway/run-postgres.sh
```

O segundo comando cria um container PostgreSQL 16 descartável sem rede externa,
sem porta publicada, sem bind mount e sem ler .env; aplica 001–030, executa fixture
transacional e remove container/volume anônimo no encerramento. Pode baixar a imagem
se ausente. MKM_GATEWAY_TEST_PG_IMAGE permite indicar outra imagem PostgreSQL confiável
compatível. Não usar banco de produção nem o lab existente para esta fixture.

## Limites e próximos incrementos

A decisão SQL não prova identidade no kernel nem encerramento de um socket. Nenhum
ticket abre conexão ainda. O transporte deverá verificar o peer real e a rota exclusiva,
revalidar autorização periodicamente, fechar na primeira negação/falha, impedir
reutilização de IP com sessões antigas e confirmar encerramento antes da liberação.
Implementar controle de concorrência/quotas, expurgo de tickets expirados, reconciliação
de sessões órfãs, revogação persistente e irrevogável mesmo se operador for reabilitado,
auditoria de conexão efetiva, timeout de inatividade (proposta de 15 min) e credenciais
administrativas distintas. O recibo de resgate não significa login no RouterOS.
Testes de corrida concorrente e de transporte real serão necessários. A migration e a fixture foram homologadas na VPS: MIGRATIONS_001_030_OK e
GATEWAY_AUTHORIZATION_POSTGRES_OK; quatro testes Node aprovados.

## Incremento HTTP — emissão autenticada

Rota POST /gateway/tickets, habilitada exclusivamente quando PROVISIONING_ENABLED=1
e MKM_ADMIN_GATEWAY_ENABLED=1. Manter a segunda flag ausente/desligada até homologar
o transporte. Corpo JSON estrito: equipmentId como string decimal canônica e protocol
winbox ou ssh. Identidade vem de sub/sid do JWT autenticado, não do corpo. Limite
inicial: dez pedidos por minuto por usuário, corpo até 1024 bytes. Resposta 201 com
id, ticket e expiresAt; Cache-Control: no-store. Resposta 403 para alvo ou operador
inelegível, 400 para corpo inválido e 503 para erro interno, sem diagnóstico sensível.
O serviço encaminha apenas o digest para a função SQL. Não há rota pública de
resgate nem de proxy TCP nesta entrega.

Arquivos de grants em deploy/gateway separados por API e transporte. DBA deve usar
roles distintas, não proprietárias do schema, sem privilégios herdados que quebrem
a separação. Não executar grants nesta homologação de rotas. Não habilitar flag,
não cadastrar operadores em banco ativo e não reiniciar serviços nesta entrega.

Testes Node usam Fastify inject, JWT real de fixture e pool simulado; não atestam
conexão HTTP com a VPS, quotas distribuídas ou integração com o transporte.
A próxima fase implementará o broker isolado, a prova de identidade no kernel
e o gerenciamento real de conexões, com fechamento em caso de falha.
