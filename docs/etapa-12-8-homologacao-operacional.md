# Etapa 12.8 — homologação integrada antes da produção

## 12.8.1 — revisão de composição e supervisão
Base API 0181e33, Electron f72b9ff. C.3.2 20/20 interativos,
Lote D 108/108 Electron e PostgreSQL/renovação aprovados.
Telegram e Brevo já receberam mensagens reais em laboratórios
12.4/12.5, inclusive incidentes físicos; não repetir esses ensaios
como se fossem inéditos. Falta o runtime integrado definitivo.

Revisão identificou lacuna: workerProcess recebia scope opcional,
mas o entrypoint não o fornecia. Agora compõe escopo restrito
por modo (publisher, telegram, email, digest), sem fallback aberto.
Composição do broker extraída para ensaio com seis arquivos
protegidos e factories sintéticas, sem abrir socket ou rede.
Probe systemd transitório inclui a sétima unit, enrollment,
com seis credenciais sintéticas e mesmas restrições selecionadas.
Não testa ainda ACL de socket real no systemd nem serviços finais.
REVIEWED_MODES vazio e REVIEWED=false permanecem intactos;
nenhum override, instalação de unit, migration ou merge.

## Critérios da próxima rodada
1. Regressão completa API, notificações, PostgreSQL e systemd probe.
2. Ensaio de runtime integrado com credenciais dedicadas, identidade,
   isolamento e provedor real; sem credenciais de produção no chat.
3. Revisão do fluxo Chat ID e confirmação via bot; preservar rate
   limiting, privacidade, deduplicação e prova de posse.
4. Revisão visual final Electron e testes de entrega real com opt-in.
5. Só então propor release gate revisado e plano 12.9 com backup,
   preflight, rollback e ativação gradual, mediante decisão explícita.

A revogação permanece definitiva; rebind futuro requer política
específica. Resumos vazios continuam bloqueados. Nenhuma promessa
de entrega exatamente uma vez. Testes desta revisão não executados.
