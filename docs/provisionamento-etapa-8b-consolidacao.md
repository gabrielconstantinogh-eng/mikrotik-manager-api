# Provisionamento — etapa 8B.1: consolidação operacional

Base adc0189 (homologação física documentada). Esta revisão consolida as correções locais da etapa 8A, sem substituir o ambiente ativo.

## Alterações

- `MKM_MANAGED_CA_PATH` permite configurar a CA pública gerenciada da API e do Monitoring Engine. O default anterior e a CA legada permanecem; caminho inválido ou arquivo indisponível falham sem fallback. O SAN IP, fingerprint, revogação e TLS autenticado não mudam. A CA deve estar em diretório administrado por root e não gravável por contas de serviço. A opção é de implantação, não HTTP.
- `bootstrapRuntime.js` mantém a verificação dev/ino entre namespace atual e referência e registra somente códigos de erro de uma lista fechada. Não registra mensagens arbitrárias, tokens, SQL ou caminhos do erro.
- `grant-namespace-access.sh` concede ACL de travessia ao usuário fixo `mkm_bootstrap_proof` quando necessário. Não concede listagem ou escrita. Se já houver acesso, não altera permissões. Se houver ACL não trivial sem acesso, recusa alteração automática para não ampliar outros grants. Depende do pacote `acl` e da conta de serviço. A travessia é do diretório compartilhado; não equivale a capacidade de entrar em outros namespaces.
- Unit oneshot separada, vinculada ao hub, executa o helper após criação do namespace. O drop-in opt-in do Bootstrap Proof exige essa unit antes do listener. Uma falha de ACL impede o listener, não altera nem faz falhar a inicialização do hub. A unit perde o estado ativo quando o hub é parado; a próxima inicialização do listener deve executar novamente o helper. Não é instalada automaticamente; a instalação definitiva deve adaptar o caminho ao checkout root-owned e verificar a ordem dos serviços. Configurações de acesso existentes que já funcionam são preservadas, inclusive eventual modo 0711 aplicado no lab; o endurecimento desse estado existente será avaliado na implantação. A ACL é reaplicada quando necessário; não implica enable de units ou recuperação automática do listener.
- `check-bootstrap-proof.sh` verifica readiness com prazo limitado, PID estável e HTTP 400 esperado em POST vazio, dentro do namespace, sem segredos. Não usa apenas `systemctl is-active`.

## Validação

Testes focados de configuração, namespace, diagnóstico, templates, REST, TLS real via socket, bootstrap e ativação. Verificar resultados do executor antes de registrar aprovação. Testes estáticos do helper não substituem teste de ACL/systemd com usuário real. A implantação, reinício de serviços, recriação do namespace, reinício do roteador/VPS e rollback estão pendentes. Nenhum instalador de produção foi introduzido: instalação recuperável e dependências systemd completas serão tratadas em 8B.2. A branch main não deve ser alterada nesta etapa.

### Resultado dos testes — 09/12/2026

- Testes executados: 33
- Aprovados: 33
- Falhas: 0
- Ignorados: 0
- Duracao: 2289,575773 ms
- Arquivos de testes: 6
- Regressao focada aprovada na VPS.
- Implantacao e recuperacao operacional ainda pendentes.
