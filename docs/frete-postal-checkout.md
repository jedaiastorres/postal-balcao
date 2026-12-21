# Postal Serviços nas lojas dos clientes

## O que foi verificado

O site oficial https://conectenvios.com.br anuncia API para cotações, postagens e rastreio, além de integrações com e-commerce. A documentação pública consultada não demonstra que aplicações e autorizações nativas da ConectEnvios possam ser transferidas para uma conta Postal com outra marca. Portanto não é correto anunciar todas as integrações do fornecedor como habilitadas no Balcão.

O projeto já importa pedidos WooCommerce, Nuvemshop, Shopify e Loja Integrada (conforme credenciais configuradas). Importar pedidos é diferente de fornecer tarifas durante o checkout. A implementação desta etapa adiciona esse segundo caminho para um piloto WooCommerce, usando a API de cotação ConectEnvios que o Balcão já utiliza, sem inventar novos endpoints do provedor.

Fontes de contrato consultadas:

- WooCommerce Shipping Method API: https://developer.woocommerce.com/docs/features/shipping/shipping-method-api/
- Shopify CarrierService (referência; não implementado nesta etapa): https://shopify.dev/docs/api/admin-rest/latest/resources/carrierservice — o registro exige permissões e elegibilidade da loja; novas implementações devem seguir a API GraphQL aplicável.
- Site ConectEnvios: https://conectenvios.com.br

## Caminho entregue

WooCommerce → plugin Postal → chave exclusiva de cotação → Balcão → ConectEnvios/tabela regional Postal → preço final → checkout com nome Postal Serviços.

O método de frete segue a API oficial WooCommerce, não depende de scraping do checkout e identifica a operadora real no rótulo: `Postal Serviços — PAC (Correios)`. A identidade principal é Postal. Não há alteração de etiqueta fiscal nem ocultação da transportadora executora.

Para instalar, use `/checkout-postal.html`. O ZIP revisado fica em `/downloads/postal-servicos-woocommerce.zip`; seu código-fonte está em `integrations/woocommerce/postal-servicos`. Reconstrua com `python3 scripts/build-woocommerce-plugin.py`. Um teste compara os arquivos do ZIP com os fontes.

## Segurança e isolamento

- Somente CLIENT proprietário de uma conexão WooCommerce conectada pode habilitar/rotacionar a chave, com sessão e CSRF do painel.
- Cada chave aleatória de 256 bits é exibida uma única vez; somente seu SHA-256 fica na tabela aditiva `ecommerce_checkout_keys`. Não é senha de usuário nem credencial de postagem.
- Consultas verificam novamente usuário ativo, perfil CLIENT, vínculo, status da conexão e chave habilitada. A exclusão da conexão remove a chave por FK; desativação e rotação bloqueiam novas consultas.
- A chave não autoriza saldo, clientes, etiquetas, coletas ou pedidos. Credenciais ConectEnvios permanecem exclusivamente no Balcão.
- Origem vem do remetente padrão do titular, não do corpo enviado pelo plugin. A loja não escolhe comissão, custo, hub ou preço de venda.
- Respostas incluem somente identificação comercial, prazo, moeda e preço final em centavos; não incluem custos internos, margens, comissões nem token de contratação.
- Limites de chamadas por IP/conexão e máximo de quatro consultas simultâneas por processo. Antes de escalar réplicas, migrar esse controle para camada distribuída.
- Plugin aceita somente URLs HTTPS das origens Postal previstas, bloqueia redirects e limita resposta. A cotação usa somente CEP, país, moeda, medidas, peso e valor; não transmite identidade completa do comprador.

## Regras financeiras e operacionais

São reutilizados `resolveOperationalQuoteOrigin`, `pointCommissionRate`, `normalizeQuote`, `aggregateVolumeQuoteSets` e `offerPostalRegional`. A transferência ao hub é somada uma única vez nos serviços parceiros e não é duplicada na opção própria Postal. Nenhum percentual ou tarifa foi reajustado.

O plugin recebe centavos inteiros e os converte uma única vez para BRL. O valor da API já é final; não é acrescentado imposto WooCommerce ao frete. O responsável fiscal da loja deve homologar a configuração antes de abrir o método a compradores.

O pagamento do checkout continua na loja. Selecionar frete não é repasse de dinheiro à Postal, não reserva tarifa e não emite etiqueta. A contratação segue o fluxo autenticado existente, com nova cotação e débito validado no Balcão. Na importação, o método e valor cobrados são preservados em `source.postalCheckout` para conciliação histórica, sem autorizar cobranças. Variações entre compra e postagem devem ser conferidas pelo lojista.

Não há contingência gratuita ou tarifa fictícia. Serviços sem preço positivo ou prazo utilizável são omitidos. Falha do fornecedor faz o método deixar de oferecer novas tarifas. Tarifas WooCommerce já calculadas podem permanecer em sessão; desabilitar imediatamente uma oferta exige desativar também o método na zona da loja.

Piloto: nacional, BRL, um volume por unidade física, até três volumes e 30 kg por pacote WooCommerce. Peso/dimensões devem representar o produto embalado; não há algoritmo de juntar itens em caixas. O prazo começa após postagem e não inclui preparação do lojista. Internacional e contratação/coleta automática continuam fora do fluxo.

## Validação e próximos passos

Testes automatizados cobrem titularidade, rotação, revogação, usuário inativo, conexão desconectada, sincronização concorrente, origem fixa, sigilo financeiro e ZIP. Harness PHP executa o plugin com contratos WordPress/WooCommerce simulados: centavos, volumes, marca, falha do provedor, falta de peso e recusa de credenciais para domínio estranho. O harness não substitui WordPress/WooCommerce reais.

Antes de anunciar disponibilidade em lojas reais, instalar em uma loja piloto autorizada, verificar checkout clássico e Blocks/tema, embalagem, impostos, variações de quantidade, serviço indisponível, pedido pago importado e conciliação da contratação. Nenhuma loja de terceiro foi alterada e nenhuma etiqueta foi emitida nos testes.

Próximos adaptadores: Nuvemshop (aplicativo logístico/autorizações), Shopify (CarrierService via API vigente e elegibilidade do plano), Loja Integrada e Yampi (contrato oficial de frete externo ou parceria para marca Postal). Obter a documentação comercial/white label do fornecedor e as autorizações das lojas antes de afirmar compatibilidade. Tray permanece sem conexão pronta.
