# Provisionamento automático — etapa 1: fundação transacional

Data: 08/12/2026. Branch feature/device-provisioning, base 2d2fc92.
Desktop: feature/device-onboarding, base 8dbdc22 (sem código novo).
Objetivo futuro: técnico cola um único script RouterOS; VPS registra peer,
certificado e monitoramento, e gateway autenticado permite WinBox/SSH
sem VPN na estação. Esta etapa não entrega o fluxo completo.

## Escopo implementado

- Migration 009: inventário explícito de endereços autorizados e reservas,
  estados reserved, key_received e cancelled; status expired derivado
  do prazo. Nenhum equipamento existente é modificado.
- Pool inicial vazio, IPv4 /32 em 10.10.0.4–254. Exclui hub .1,
  laboratório .2 e estação .3. Operador deve conferir IPs, AllowedIPs,
  rotas e reservas externas antes de inserir cada endereço. Banco sozinho
  não conhece peers manuais ou aliases DNS. Não preencher por faixa cega.
- Reserva usa transação READ COMMITTED, lock da tabela equipments
  e linha de pool, índice único parcial, auditoria no mesmo commit.
  Trigger impede cadastro manual de host IP literal reservado.
  Serviço CRUD retorna conflito 409 para essa restrição. Sem alterar
  permissões ou regra de monitoramento. Locks podem causar espera breve
  em escritas; timeout de 5s na reserva.
- Token de 256 bits, base64url, validade de 30 minutos, apenas hash SHA-256
  persistido; resposta de criação contém token uma vez, nunca list/get/audit.
  Sem cache. Não armazenar token em logs, URL, histórico ou clipboard permanente.
- Contrato interno acceptActivation valida token/ID/chave pública,
  consome token atomicamente e muda para key_received. Não há rota pública
  de ativação; nenhum peer é instalado. A validação da chave é sintática,
  não prova posse da privada ou validade operacional.
- Expiração invalida token, mas não libera IP. Cancelamento explícito
  permitido apenas em reserved, inclusive expirado; key_received exige
  revogação futura controlada. Sem reuso automático de endereço possivelmente
  instalado no hub. Para nova tentativa de reserva sem chave, cancelar e criar.
- Auditoria registra operador, IP reservado, estado e ação; sem token,
  hash, chave privada ou credenciais. Todos os operadores autorizados
  podem consultar/cancelar reservas da equipe (modelo compartilhado atual).

## Rotas experimentais

Registro opt-in em src/app.js: PROVISIONING_ENABLED=1 e
PROVISIONING_USER_IDS=<IDs de operadores explicitamente autorizados>.
Default: rotas ausentes, não habilitar no servidor operacional agora.
Sem allowlist, acesso negado. Sessões JWT revogáveis existentes, rate
limit por usuário (criação/cancelamento 10/min, leitura 30/min por rota).
Token retornado somente na criação. Não há endpoint para receber o token.

| Método | Rota | Finalidade |
|---|---|---|
| POST | /provisioning/reservations | Reserva e token de ativação |
| GET | /provisioning/reservations | Listagem paginada |
| GET | /provisioning/reservations/:id | Consulta de estado |
| DELETE | /provisioning/reservations/:id | Cancelar reserva ainda não consumida |

Criação aceita name e description opcional. Não aceita escolha de host,
comandos ou destinos arbitrários. Não cria registro em equipments nem
monitoring_settings até haver uma futura transição de ativação validada.
Sem mudanças em WireGuard, firewall, Nginx, CA, systemd ou dependências.

## Testes

```bash
node --test tests/provisioning/*.test.js
```

Esperados: 11 testes novos (10 unitários/rotas + 1 PostgreSQL, skip por padrão).
Teste real: usar somente PostgreSQL descartável (não o banco operacional),
configurar PROVISIONING_TEST_DATABASE_URL por ambiente de teste, executar
o mesmo comando. Cria schema isolado, aplica migrations 001–009, verifica
pool vazio, concorrência, colisão com CRUD legado, token de uso único,
expiração, cancelamento e auditoria, remove schema ao concluir.
Não aplicar migration na VPS real até homologação. O assistente não
conseguiu clonar GitHub no container (DNS indisponível) e não possui
PostgreSQL local; resultados ainda não confirmados.

## Próximas etapas

1. Homologar fundação no PostgreSQL descartável.
2. Agente WireGuard de privilégio mínimo, estado desejado/observado,
   persistência do peer, reconciliação e revogação. Validar IP e chave
   contra hub real, isolamento de peers e recuperação de falhas.
3. Bootstrap HTTPS confiável e token de ativação; RouterOS gera a chave
   privada localmente. Provar posse pelo túnel. CA/CSR, SAN IP, renovação,
   credenciais REST exclusivas. Não enviar a chave privada da CA.
4. Script idempotente e seguro em laboratório, regras input limitadas
   à VPS, sem remover firewall/NAT/DHCP/rotas existentes; preservar
   serviços e certificados do cliente e tratar conflito/rollback.
5. Assistente Electron, progresso real e conclusão só após handshake,
   TLS, REST autenticado e primeira coleta. Criar equipamento/settings
   atomicamente, transferindo reserva sem janela de duplicidade.
6. Gateway remoto autenticado para WinBox/SSH; manter modo atual durante
   transição. Validar isolamento, auditoria, limites e revogação.
7. Homologação com equipamentos reais autorizados, depois remover
   dependência de WireGuard no PC.

Não usar os tokens desta etapa em roteadores: não há script operacional,
nem endpoint de bootstrap. A implementação é uma fundação, não uma
ativação completa e não foi implantada.
