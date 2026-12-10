# Etapa 9.6 — remoção automática de chaves SSH encerradas

Base: `9bdd075cb4f2ee7169e398c65512d3cfcfc9e44e`. Migration 029. Opt-in `MKM_ENROLLMENT_GC_ENABLED=1` no executor existente; desligado por padrão. Não cria acesso HTTP, novo usuário Linux ou capacidade systemd.

## Contrato

- Somente reserva retired, isolamento confirmado, peer desejado/observado absent após solicitação, sem credencial TLS/SSH/renovação ativa, sem bootstrap ainda válido e sem credencial de monitoramento ativa. Uma sessão apenas expirada não autoriza remoção. Registro de matrícula automática ou SSH revogado é obrigatório.
- Lock do reconciliador 704007 e lock por reserva 704008; reconsulta da elegibilidade e inspeção real do hub dentro do namespace. Chave WireGuard antiga deve estar ausente. IP reaproveitado por uma nova reserva não impede o expurgo da antiga, pois nenhum comando de rede é executado e o caminho é indexado pela reserva, não pelo IP.
- Diretórios e arquivos confiáveis root-owned, grupo de manutenção, metadados e nomes estritos; não segue links nem remove arquivos desconhecidos. Matrícula automática exige marcador da reserva; se a chave foi publicada, confere a chave pública derivada pelo serviço OpenSSH não privilegiado. Matrícula manual exige pin revogado e correspondência do known_hosts; não há chave pública de cliente registrada para vincular retrospectivamente uma chave manual.
- Renomeia atomicamente o diretório para `.retired-ID` no mesmo filesystem, sincroniza o diretório e remove somente arquivos conhecidos, chave privada primeiro. Reinício retoma a limpeza do diretório reservado; não aceita árvore simultânea original/quarentena. A confiança nessa quarentena depende da raiz ser escrita exclusivamente por root confiável.
- Uma reserva por ciclo ocioso do executor de matrícula. Falhas ficam deferred com retry após 5 minutos, sem bloquear outras reservas. Registra recibo removed/absent e audit log sem conteúdo privado. Se houver falha de banco após unlink, próxima execução registra absent, não inventa comprovação anterior. O recibo não atesta eliminação de backups ou cópias externas.
- Não remove cópias manuais fora da raiz de chaves, backups, snapshots, journals de renovação, nem diretórios temporários `.enrollment-*` sem vínculo verificável. Esses resíduos exigem política separada. Unlink não é garantia de apagamento físico de blocos.
- Em caso de conflito ou metadado inesperado, preservar arquivos e revisar. Não remove chaves de reservas ativas, não libera IP, não modifica peer, não altera certificado/monitoramento. A execução de manutenção já iniciada pode reter descritor aberto; isolamento confirmado impede uso normal pela VPN.

## Validação

9 testes locais Node.js aprovados com arquivos fictícios em diretório descartável root-owned. Testes PostgreSQL e regressão integral de matrícula incluídos no instalador de staging; homologação real e implantação pendentes. O laboratório ativo não é modificado pelo instalador de staging.
