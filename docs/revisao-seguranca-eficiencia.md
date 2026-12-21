# Revisão de segurança, consistência e eficiência

## Complemento: alertas de dependências de planilhas resolvidos

Após a publicação da revisão inicial (#55), a cadeia `exceljs → archiver / zip-stream → archiver-utils → glob` foi atualizada por override direcionado a `archiver-utils`. O lockfile passou a resolver ambas as cópias para `glob@14.0.9`, que inclui a correção do GHSA-c6wh-w8c3-cv3g. Não houve downgrade de ExcelJS nem alteração dos modelos ou regras financeiras.

O resultado atual de `npm audit` é **zero vulnerabilidades**, incluindo os cinco alertas moderados descritos historicamente abaixo. Os testes adicionais verificam exclusões absolutas em diretórios com chaves literais nos dois consumidores de glob e a escrita/leitura Excel por streaming com preservação de CEPs, valores e formatação. A suíte completa passa com **249 testes**. Isso resolve a pendência de dependências; limites de descompressão de uploads e as demais recomendações do relatório continuam sendo trabalhos separados.

## Escopo e situação

Revisão do código a partir de `259485b` (main), com verificação somente de leitura da aplicação publicada em https://postal-balcao-production.up.railway.app. A aplicação respondeu ao health check e o último deployment consultado estava saudável, com uma réplica. As correções deste relatório estão em uma proposta de alteração; não foram aplicadas à produção nesta revisão.

Foram examinados principalmente autenticação, cadastros, carteira, recargas, estoque, processamento de webhooks, transporte das integrações de e-commerce e dependências. Esta revisão não equivale a um teste de invasão completo nem certifica todos os fluxos do sistema. Não foram emitidos envios, efetuados pagamentos, apagados dados ou alteradas configurações de produção.

## Problemas corrigidos na proposta

| Prioridade | Evidência encontrada | Correção |
| --- | --- | --- |
| Alta | Funções de carteira, recarga, coleta e estoque executavam BEGIN/COMMIT por `pool.query`, sem garantir a mesma conexão para todas as instruções. | Helper reserva uma conexão até o fim da transação, faz rollback e libera/descarta a conexão corretamente. Aplicado também à criação de pedido com débito. |
| Alta | Cadastro com e-mail existente fazia UPDATE por conflito, podendo substituir senha, perfil e vínculo. A consulta prévia ao cadastro não impedia concorrência. | INSERT sem sobrescrita; a restrição única preserva a conta existente e os handlers tratam o conflito. |
| Alta | Cookies anteriores à troca de senha permaneciam válidos no painel principal. | Versão de sessão no banco e cookie; alterações de senha, perfil, vínculo ou ativação revogam as sessões anteriores. |
| Alta | Hash de recuperação do master configurado era reaplicado a cada reinício. | Recuperação de conta existente exige `ADMIN_PASSWORD_RESET_ON_BOOT=true`; padrão desabilitado. |
| Alta | Verificador aceitava formato de hash sem validação suficiente, inclusive resultado esperado vazio. | Validação estrita do formato e dos limites antes da comparação; dados inválidos falham sem autenticar. |
| Alta | Dois alertas de dependências estavam ligados à extração ZIP utilizada pelo ExcelJS. | Atualização de unzipper por override compatível; os alertas altos deixaram de aparecer no audit. |
| Média | Repetições de movimentações não conferiam proprietário, valor, tipo e pedido da chave de idempotência. Recarga com lançamento previamente existente podia incrementar o saldo novamente. | Bloqueio da conta durante operação, conferência da identidade da movimentação e rollback quando uma recarga requer conciliação. Valores não finitos são rejeitados. |
| Média | Worker de eventos Asaas podia rodar simultaneamente por timer e disparo imediato. | Exclusão por processo, liberada em finally, inclusive após erro. |
| Média | Filtros e paginação de pedidos eram removidos pela normalização da URL no transporte e-commerce. | Validação do endereço preserva caminho e query da requisição. |
| Média | Redirecionamentos e-commerce podiam enviar credenciais para outra origem; bloqueio de endereços não públicos era incompleto. | Redirecionamento entre origens recusado e classificação de IP por biblioteca, incluindo IPv4 mapeado em IPv6 e CGNAT. Ainda falta fixar a resolução DNS na conexão. |
| Média | Mapa de tentativas de login podia crescer sem limite. | Chaves de tamanho fixo, expiração e limite de entradas; o controle continua local ao processo. |
| Eficiência | Validação de usuário consultava novamente o ponto, embora a primeira consulta já trouxesse sua situação atual. | Reutilização do JOIN: de duas consultas para uma nesse fluxo, sem cache de permissões. |

Preços, percentuais e valores de repasse não foram reajustados. Foram adicionadas validações de consistência, inclusive para impedir uma configuração de coleta cujo repasse supere a tarifa cobrada; uma política deliberada de subsídio precisaria de regra financeira específica antes de liberar esse cenário.

## Validação

- Baseline: 227 testes aprovados. Resultado final: **247 aprovados, zero falhas ou testes ignorados**.
- Novos casos cobrem rollback de saldo e estoque, falhas de conexão/commit, repetição de recarga, conflito de idempotência, preservação de conta existente, revogação de sessão, recuperação do master, filtros de pedidos, redirecionamento de credenciais, endereços restritos e sobreposição do worker.
- Testes SQL utilizam PGlite com reservas serializadas de conexão; mocks separados verificam a vinculação entre transação e conexão. Isso não substitui um teste concorrente com várias conexões PostgreSQL reais.
- `npm audit`: de 7 alertas (2 altos e 5 moderados) para **5 moderados, zero altos/críticos**. Permanecem glob, archiver, archiver-utils, zip-stream e exceljs na mesma cadeia. Não foi aplicado downgrade forçado de ExcelJS, que mudaria a API utilizada pelo sistema.
- `git diff --check` sem erros.
- Amostras HTTP externas: health ~810 ms, configuração pública ~484 ms e página inicial ~551 ms. São medições individuais com rede incluída, sem valor de benchmark de carga ou latência exclusiva do servidor.

## Próximas melhorias prioritárias

1. **TLS do banco:** substituir `rejectUnauthorized:false` por validação de certificado com a CA adequada ao provedor. Validar conectividade em homologação antes da troca.
2. **Senhas sem bloquear o servidor:** migrar PBKDF2 síncrono para API assíncrona, com limites de concorrência e teste de carga. A implementação atual pode bloquear o event loop durante logins simultâneos.
3. **Importação de planilhas:** resolver os cinco alertas moderados sem quebrar compatibilidade e impor limites de descompressão, linhas e memória, além do limite do upload comprimido.
4. **SSRF e DNS:** usar resolução validada também no estabelecimento da conexão. Hoje a validação DNS ocorre antes do fetch, deixando uma janela de mudança de resolução.
5. **Cadastro público atômico:** agrupar a criação do usuário e da conta cliente em uma única transação; a separação atual pode deixar cadastro parcial após falha.
6. **Escala horizontal:** antes de adicionar réplicas, implementar claim de jobs no banco e limitação distribuída de login. O guard do worker e o mapa de tentativas são por processo.
7. **Cache e observabilidade:** marcar respostas privadas como no-store e permitir cache de arquivos estáticos versionados; medir p95, erros e consultas lentas antes de otimizações adicionais. Hoje os arquivos estáticos são enviados sem reaproveitamento de cache.
8. **Manutenção:** separar autenticação, operações financeiras, provedores e rotas do servidor principal em módulos; preservar testes de regras de negócio durante essa extração.

## Cuidados para publicação

A migração é aditiva: `app_users.session_version INTEGER NOT NULL DEFAULT 0`, executada pela inicialização existente. Cookies anteriores são tratados como versão zero e passam a ser recusados após alteração de segurança da conta; a migração isolada não força logout geral.

A configuração de recuperação do master mudou intencionalmente: manter um hash configurado não altera mais a senha de uma conta existente em todo reinício. Para recuperação deliberada, ativar a flag temporariamente e desativá-la após a manutenção. A criação inicial do master continua usando o hash configurado.

Validar em homologação com PostgreSQL real: concorrência na mesma carteira, repetição de webhooks, estoque insuficiente, troca de senha e importação/exportação Excel. Após publicar, acompanhar erros, fila de eventos e reconciliação entre saldos e lançamentos. Não executar scripts de limpeza operacional como parte desta atualização.
