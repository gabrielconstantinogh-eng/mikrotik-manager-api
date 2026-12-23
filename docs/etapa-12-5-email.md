# Etapa 12.5 — E-mail seletivo e resumo diário

Base 181193e, Telegram 12.4/12.4B homologado. 12.5.1: operador confirmou
envio real HTML pelo Brevo via HTTPS 443 na VPS InterServer, após corrigir
HTTP 403 ajustando Read & Write da chave API. Remetente Gmail verificado,
sem domínio próprio. Sem SMTP local. Não registrar chave ou endereços reais.
Não afirmar entregabilidade geral com base em um envio.

## Decisões
Telegram permanece inalterado. E-mail imediato apenas para incidentes
prioritários confirmados e recorrências; recuperação imediata se houve
alerta de abertura; problemas menores agregados por destinatário/período
em resumo diário no horário e fuso escolhidos. Propostas a validar: três
quedas distintas em 60 min ou cinco em 24h, com supressão por episódio de
recorrência. Não inferir falha WAN/WireGuard de erro REST. Não contar
observações repetidas como incidentes. Resumo usa dados e regras, não IA.
Persistir preferências, janelas, identidade do digest e fila; não fabricar
evento de monitoramento para representar relatório. Revisar retenção e
autorização antes de implantação. Provedor aceitou não significa inbox.

## Lote 12.5.2–12.5.4
Cliente Brevo com fetch nativo, endpoint fixo, HTTPS, sem redirects, timeout
15s e AbortSignal; um destinatário, HTML e texto; erro sanitizado, 429 com
Retry-After quando válido. 401/403 tratados como configuração/permissão;
400/422 rejeição de requisição sem inferir endereço inválido. Resultado
ambíguo nunca declarado sucesso. Sem retry automático nem idempotência
externa garantida. Não registrar resposta bruta ou messageId.
Vinculação por desafio canônico de 32 bytes, hash persistido, validade de
10 minutos, envio após COMMIT, renovação só após expiração, confirmação
pelo usuário ativo proprietário, tentativas negativas persistidas, opt-in
separado. Nenhum endpoint/IPC nesta rodada. Limite de cadastros por usuário,
rate limit global e segurança de logs obrigatórios antes de expor endpoints.
Templates HTML simples compatíveis com clientes de e-mail e texto puro;
somente projeção enumerada e IDs, sem detalhes livres, UTC; duração na
recuperação se timestamp inicial válido. Sem dependência nova.
Testes unitários adicionados; execução pendente. Sem migration, runtime,
alteração Telegram, main ou produção.

## Próximos lotes
12.5.5 política seletiva, 12.5.6 correlação, 12.5.7 digest, 12.5.8 agenda
persistente, 12.5.9 adaptadores e outbox, 12.5.10 regressão, 12.5.11 envio
real, 12.5.12 homologação física, 12.5.13 documentação. Workers permanentes
e privilégios mínimos na 12.6; UI na 12.7.

## Lote 12.5.5–12.5.7 — fundação pura
EmailNotificationPolicy chama a política existente para autorização, silêncio,
evidência e transição. Telegram e enfileiramento existentes não mudam. Qualidade,
failover/failback e recuperação sem abertura aceita vão ao resumo. Falha de
gerência e indisponibilidade WAN comprovada são urgentes; queda isolada com
redundância comprovada vai ao resumo, mas queda crítica sem redundância
comprovada é urgente como falha de link, sem afirmar perda total de internet.
Opt-ins independentes; cooldown imediato não elimina histórico elegível.
Recuperação imediata depende de aceitação anterior da abertura, não de mera
intenção enfileirada. O futuro publicador deve resolver corrida entre abertura
pendente e recuperação; nenhum caller integrado neste lote.

CorrelationEngine conta intervalos distintos por equipamento/interface,
unindo sintomas sobrepostos ou contíguos e deduplicando IDs. Limites
provisórios 3 em 60min ou 5 em 24h, janela por início, histórico completo.
Marcador persistido futuro por destinatário/link: no máximo um novo alerta
por 24h e apenas com novo episódio; decisão conservadora, não rearmamento
por estabilidade ainda. O repositório futuro deve carregar intervalos que
cruzam a janela e verificar evidência histórica; não confiar em flags HTTP.
Sem tipo WireGuard específico no schema existente.

DailyDigestEngine agrega projeções previamente autorizadas e elegíveis por
equipamento/interface/tipo, com janela semiaberta, contagens de abertura,
resolução, transições pontuais, pendências ao fim, duração recortada e
ordenação por gravidade. Duração é soma de incidentes por grupo, não downtime
único nem disponibilidade; não inventar disponibilidade sem cobertura.
Não incluir mensagens livres, IPs ou detalhes. Falha fechada se histórico
incompleto ou escopo indevido. Ainda não há SQL, template final de digest,
agenda, identidade persistente ou envio. Os limites de entrada não autorizam
truncar silenciosamente resultados. Próximo lote 12.5.8–12.5.9 deve definir
persistência, consulta histórica autorizada, deduplicação transacional e
adaptadores. 15 testes novos de fundação; execução pendente.
