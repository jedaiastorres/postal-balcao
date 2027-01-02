# Pagamento automático de carrinho ConectEnvios — preparação para homologação

**Estado: rascunho, não ativar em produção.** Este módulo não tem endpoint de pagamento configurado, não chama a ConectEnvios real, não é importado dos workers e não altera o banco até `init()` ser chamado. A intenção é adicionar uma etapa separada após o pagamento do cliente, sem recriar a postagem.

## Diagnóstico

- Balcão: `createShipmentFromOrderUnlocked` em `server.js` cria o carrinho com `POST /cart`. Quando existe ID de carrinho, `refreshShipmentFromProvider` usa `GET /cart/:id`; não paga o carrinho. O worker de confirmação apenas consulta.
- White Label: `reconcile` de `white_label_postings.js` valida o checkout Asaas, cria o carrinho uma única vez, e o worker de status CART apenas consulta.
- O histórico do repositório registra a remoção da tentativa de criar outro carrinho com `payment_mode`. Não restabelecer esse comportamento: pode duplicar o frete.
- A interface pública da ConectEnvios informa que sua API de integração ERP/loja e o protocolo de integração de assistente são distintos. O atendimento via assistente requer confirmação individual e não é adaptador para a compra automática de carrinhos do ERP.

## Contrato a confirmar com a ConectEnvios

1. Operação oficialmente suportada para pagar **o carrinho existente** com o saldo da conta utilizada pelo Postal Balcão, sem criar pedidos novos; URL, método, autenticação, corpo da requisição e resposta.
2. Consulta autenticada de status financeiro do carrinho, identificadores de todos os pacotes, valor total do custo (em centavos), valor efetivamente debitado e saldo disponível.
3. Garantia de que a operação recusa carrinho já pago, valor divergente e pacote divergente, de forma atômica; suporte a chave idempotente e consulta de resultado após erro ou timeout. Se não houver uma garantia explícita, não automatizar a chamada de débito.
4. Erros comprovadamente sem débito, saldo insuficiente, reversão de emissão e política de reprocessamento. Sem confirmação inequívoca, manter revisão e não reenviar.
5. Como baixar etiquetas A6, declarações e rastreio dos pacotes após o pagamento (incluindo múltiplos volumes) e ambiente de teste sem movimentação real.

Não usar endpoints privados adivinhados, requisições OPTIONS como prova de contrato, token de assistente como token da API de loja ou reenvio de POST /cart para tentar pagar.

## Integração a concluir

- Alta confiança: consultar servidor/provedor Asaas antes de autorizar débito; exigir confirmação verificável do checkout específico, mesmo valor e referência do pedido; validar split/perfil/carteira para White Label. Não confiar em informação de pagamento vinda do navegador ou apenas na entrega de um webhook. Para modalidade saldo do cliente, verificar débito e pedido persistidos na mesma transação. Revalidar contra cancelamento/estorno antes do consumo.
- Montar a entrada de `settleWalletCart` exclusivamente dos registros persistidos, não de parâmetros enviados pelo cliente. `accountScope` deve ser identificador estável, igual para Balcão/WL quando usam a mesma conta ConectEnvios; não usar tokens como chave. `packageIds` são todos os IDs remotos persistidos, sem duplicatas. `expectedTotalCents` é custo original do provedor, não valor de venda/comissão/repasse.
- Acesso ao carrinho restrito ao pedido e tenant/autorização WL corretos. Nunca debitar pacote da modalidade POSTAL_OWN, simulação, carrinho sem vínculo ou pedido ainda não confirmado.
- Implementar adaptador oficial: `inspect(cartId)` devolve {cartId, packageIds, paymentState, totalCents, balanceCents}. IDs padronizados como strings, valores inteiros em centavos; estado UNKNOWN se resposta ambígua. Para PAID, totalCents deve representar o valor comprovadamente debitado/conciliado, e não apenas a cotação. `payExistingCart` deve aceitar IDs, custo esperado e chave idempotente e verificar atomicamente que o carrinho e o custo não mudaram. Marcar `supportsAtomicSettlement` somente após verificar esse contrato.
- Inicializar o repositório PostgreSQL com migração aditiva homologada, sem alterar histórico das tabelas existentes. A restrição primária por conta + carrinho permite um único claim mesmo entre processos. Não apagar e não resetar claims incertos; recuperação depende de conciliação explícita, por consulta de status/recibo.
- Chamar a mesma rotina no Balcão e WL **somente depois de persistir** o cart_id e todos os pacotes do pedido. Usar a rotina tanto após criação quanto na consulta periódica de carrinhos elegíveis; jamais emitir sem pagamento do cliente.
- Só marcar pagamento do provedor confirmado com resposta financeira verificável. Recuperar documentos com as rotinas já existentes, usando o mesmo carrinho. Se o provedor estiver pago e ainda não houver etiqueta/rastreio, continuar consultando sem novo débito.
- Ativar por configuração de ambiente inicialmente desabilitada e liberação específica do MASTER. Não pagar automaticamente pedidos históricos existentes até uma conciliação individual de elegibilidade, custos e situação do pagamento. Preservar botão de reprocessamento (consulta ao carrinho, nunca duplicar débito).
- Exibir ao operador: aguardando pagamento do cliente, pagamento confirmado, aguardando saldo ConectEnvios, pagamento em validação, aguardando documentos, etiqueta disponível, divergência para revisão. Alertar MASTER por saldo baixo sem recarga automática.

## Validação

Testes isolados simulados: `node --test test/provider_wallet_payment.test.js`. Casos de pagamento único, simulação ou cliente não pago, adaptador não homologado, concorrência, vinculação errada, saldo insuficiente, diferença de preço, divergência de carrinho/pacotes, estado indefinido, carrinho já pago, timeout, erro 503 e interrupção após claim. Nenhuma cobrança real foi realizada.

Ainda pendente: teste transacional com PostgreSQL real em ambiente de homologação, adaptador e respostas oficiais, testes integrados dos workers, verificação do controle de acesso e split, build/testes completos da aplicação, implantação controlada e observação do primeiro envio autorizado.
