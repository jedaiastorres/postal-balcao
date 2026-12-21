Postal Serviços — Frete no Checkout (piloto 0.1.0)

1. Conecte a loja WooCommerce ao Postal Balcão e cadastre o remetente padrão com CEP real.
2. Em Integrações, abra Frete Postal no checkout e gere uma chave exclusiva.
3. Instale este ZIP no WordPress, ative o plugin e adicione Postal Serviços em WooCommerce > Configurações > Entrega > Zonas de entrega.
4. Cole a URL e a chave geradas. A credencial ConectEnvios nunca vai para o WordPress.
5. Informe peso e dimensões REAIS dos produtos embalados; ajuste o peso da embalagem se necessário.
6. Faça compras de teste antes de habilitar na loja real, incluindo checkout clássico e Blocks conforme o tema utilizado.

Escopo: destinos BR, moeda BRL, uma embalagem separada por unidade física, até 3 volumes e 30 kg por pacote WooCommerce. Não há agrupamento automático de itens em caixa. Produtos virtuais não geram volume. Sem medidas, fora dos limites ou em falha de provedor, a opção Postal não é ofertada; não é aplicado frete grátis nem preço fixo de contingência.

Os preços são finais, calculados pela Postal com as margens vigentes e eventual transferência ao hub. WooCommerce não acrescenta imposto ao frete retornado; revisar a política fiscal da loja na homologação. O prazo começa após postagem; tempo de preparação da loja não está incluído.

Selecionar frete não compra etiqueta, não reserva preço e não debita carteira. O pedido pago é importado pelo conector WooCommerce já existente e a contratação é confirmada no Balcão após nova cotação. Diferenças de embalagem, tempo ou tarifa precisam ser conferidas pelo lojista. Não há emissão automática, coleta automática nem frete internacional.

Para suspender novas consultas, desabilite a chave no Balcão e o método na zona WooCommerce. A loja pode reutilizar tarifas já calculadas na sessão: a desativação imediata do método deve ser feita também no WooCommerce. Gerar nova chave revoga a anterior para novas consultas.

Somente CEP de destino, moeda, país, peso, medidas e valor declarado são enviados à Postal para cotar. Não são enviados nome, documento ou endereço completo do comprador. A Postal consulta a ConectEnvios no servidor. Adeque o aviso de privacidade da loja ao uso deste serviço.

Licença MIT. Direitos sobre a marca Postal Serviços permanecem com seus titulares.
