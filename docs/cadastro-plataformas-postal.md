# Cadastro da Postal Serviços nas plataformas de e-commerce

Pesquisa em fontes oficiais realizada em 21/12/2026. Escopo: Nuvemshop, Shopify, Yampi, Tray e Loja Integrada, além do piloto WooCommerce já desenvolvido. Este documento prepara cadastros; não comprova aprovação como parceiro, não representa envio de formulários e não autoriza despesas ou contratos.

## Resultado e prioridade

| Plataforma | Caminho oficial | Condição para frete Postal no checkout | Pendência principal |
| --- | --- | --- | --- |
| Yampi | Conta no Portal de Parceiros, perfil Desenvolvedor/Parceiro Tech, aplicativo e homologação | API de Frete externa documentada; para atender outras lojas, aplicativo publicado e OAuth | Cadastro empresarial, adaptador Yampi, assinatura de requisições, resposta em até 3 segundos e teste em loja |
| Nuvemshop | Portal de Parceiros, app categoria Shipping e liberação da Shipping API | Cadastro de shipping carrier/serviços e callback de tarifas; liberação específica para parceiros brasileiros | Solicitar liberação para conta e lojas demo; homologação complementar de Shipping |
| Shopify | Organização Partner, Dev Dashboard e distribuição pública para lojas de clientes independentes | CarrierService, escopo write_shipping e elegibilidade de cada loja | Cadastro/App Store, revisão, adaptador e plano da loja compatível |
| Tray | Formulário Quero Ser Parceiro, alinhamento comercial, contrato e credenciais | Desenvolvimento/homologação; confirmar habilitação e contrato do gateway de frete Postal com Parcerias | Negociação comercial, consumer_key/consumer_secret e loja de teste |
| Loja Integrada | Solicitação de Chave de Aplicação como provedor e negociação de parceria logística | A API aberta não permite adicionar soluções externas de frete; exige canal oficial/homologação | Parceria de frete específica, separada do cadastro da API de pedidos |

Prioridade sugerida: Yampi e Nuvemshop; Shopify para lojas elegíveis; Tray e Loja Integrada em paralelo na frente comercial. WooCommerce permanece em piloto até homologação em loja autorizada.

Não foi confirmada uma lista pública completa e estável de todas as plataformas disponíveis na conta ConectEnvios. O fornecedor anuncia integrações e materiais citam Nuvemshop, WooCommerce e Loja Integrada, mas isso não transfere aplicativos nem autorizações para a Postal. A matriz acima contempla os alvos já discutidos; não deve ser divulgada como catálogo integral de integrações homologadas da ConectEnvios.

## 1. Yampi

**Cadastro:** https://partners.yampi.com.br/login

O artigo oficial orienta criar conta, aceitar os termos, ativar a parceria Desenvolvedor e confirmar o e-mail. A análise de perfil pode pedir site, redes sociais ou URL de projetos. O e-mail deve ser escolhido com cuidado: a documentação informa uma conta com um único e-mail e sem troca direta posterior.

**Aplicativo:** configurar URL de entrada e callback HTTPS, registrar Client ID, implementar OAuth 2.0 com PKCE e permissões mínimas. A documentação distingue uso próprio com token/secret-key de distribuição para outras lojas, que exige publicação e OAuth.

**Informações para a vitrine:** nome, categoria, resumo de até 62 caracteres, descrição, tutorial, vídeo tutorial e logo PNG/JPEG 512×512 de até 2 MB. Funções têm limite de 240 caracteres por item. Site e link de gerenciamento aparecem como opcionais na página consultada.

**Frete externo:** o lojista cadastra nome da API, URL e headers em Configurações → Logística → API de Frete. A plataforma faz POST com CEP, carrinho e SKUs; a resposta utiliza `quotes` com nome, serviço, preço em reais, prazo e identificador. O adaptador precisa atender ao contrato Yampi e validar a assinatura documentada. O gateway WooCommerce atual não atende esse contrato automaticamente. O limite documentado é **3 segundos** por resposta: medir latência real e adaptar cache/concurrency antes de habilitar.

**Homologação:** aplicativo funcional em loja de testes, OAuth, documentação para análise, tutorial, escopos e justificativas de acesso (mínimo de 100 caracteres). A página informa até **14 dias úteis** para análise, reiniciados em reenvio. O programa permite até cinco lojas de teste. O artigo não prevê comissão automática sobre receita faturada diretamente pelo app, mas parcerias comerciais podem ter condições próprias; não assumir ausência de outros custos.

Fontes:

- https://help.yampi.com.br/pt-BR/articles/10154916-como-me-tornar-um-parceiro-tech
- https://docs.yampi.com.br/api-reference/oauth
- https://docs.yampi.com.br/api-reference/logistica/api-de-frete/introduction
- https://docs.yampi.com.br/api-reference/logistica/api-de-frete/criar-api-de-frete
- https://docs.yampi.com.br/apps/parcerias-e-painel/gerenciar-informacoes-do-aplicativo
- https://docs.yampi.com.br/apps/testes-e-validacao/submissao-de-aplicativos-para-homologacao

Canais publicados: `partners@yampi.com.br` para categoria/parceria e `integre@yampi.com.br` para integração. Nenhuma mensagem foi enviada.

## 2. Nuvemshop

**Cadastro:** https://www.nuvemshop.com.br/parceiros — portal técnico também referenciado em https://partners.tiendanube.com.

Criar app com dados reais, categoria **Shipping**, Redirect URL e descrição dos serviços. O guia Shipping Provider lista `write_shipping`, `write_orders` e `read_customers`; justificar permissões e confirmar o escopo mínimo do fluxo efetivamente implementado.

**Habilitação indispensável no Brasil:** a Shipping API não vem habilitada por padrão para parceiros brasileiros. O guia direciona ao formulário https://forms.gle/oqP1BrtwMzNb7xCM9 para habilitar a conta e lojas demo. A consulta pública ao formulário exigiu login; seus campos internos não foram confirmados.

O fluxo cria um shipping carrier com nome da empresa, callback de tarifas e tipos de entrega/retirada suportados. Cada integrador deve gerar um carrier e associar os serviços conforme a documentação.

**Homologação/publicação:** Shipping recebe validação complementar, com roteiro e vídeo de demonstração. Configurar webhooks obrigatórios de privacidade, imagens, ícone, informações de cobrança, descrição e FAQ com contatos de suporte e contas de teste. O guia de homologação informa até **30 dias úteis para resposta após envio dos artefatos**, sem garantia de aprovação nesse prazo. Dimensões de imagens devem ser conferidas no portal vigente.

Se o app injetar scripts na vitrine ou checkout, deve seguir a exigência de NubeSDK. Um callback de tarifas exclusivamente backend não deve ser confundido com injeção de scripts.

Fontes:

- https://dev.nuvemshop.com.br/docs/getting-started
- https://nuvemshop.dev/api/guides/shipping-provider
- https://dev.nuvemshop.com.br/docs/homologation/overview
- https://dev.nuvemshop.com.br/docs/publication/requirements

## 3. Shopify

**Cadastro:** https://www.shopify.com/partners e https://dev.shopify.com/dashboard.

Para um serviço destinado a várias lojas independentes, selecionar distribuição pública e seguir a revisão da App Store. A distribuição customizada é limitada a uma loja, lojas da mesma organização Plus ou desenvolvimento, conforme a documentação; não usar essa modalidade como substituto da distribuição pública para clientes independentes.

**Dados e custos de inscrição pública:** organização/responsável, informações do negócio, contas de desenvolvedor associadas quando houver, permissões administrativas/financeiras adequadas e forma de pagamento. A fonte consultada informa taxa única de **US$ 19 por conta Partner** para inscrição na App Store; confirmar a condição na tela de pagamento. Criar conta Partner não equivale a autorizar essa cobrança. Regras de billing/revenue share do app precisam ser avaliadas separadamente do valor do frete.

**Frete no checkout:** implementar CarrierService na API GraphQL vigente, solicitar `write_shipping` e configurar callback público. A loja precisa ter o recurso de cálculo por transportadora habilitado. A documentação lista Advanced ou superior, determinadas condições de plano/cobrança anual ou recurso adicional, e lojas de desenvolvimento elegíveis. Os nomes comerciais/condições devem ser confirmados para cada loja com a Shopify, antes de prometer disponibilidade em qualquer plano.

Preparar política de privacidade, URLs de instalação/OAuth, suporte, dados para revisão, teste de instalação e tratamento dos webhooks de conformidade aplicáveis. Criar o carrier também não dispensa verificar os perfis de frete onde as tarifas serão usadas.

Fontes:

- https://shopify.dev/docs/apps/launch/distribution
- https://shopify.dev/docs/apps/launch/distribution/revenue-share
- https://shopify.dev/docs/api/admin-graphql/latest/objects/DeliveryCarrierService

## 4. Tray

**Cadastro indicado pela documentação:** https://www.tray.com.br/quero-ser-parceiro/

O processo começa com formulário e contato de Parcerias. O texto oficial prevê apresentação do programa, análise do negócio, negociação das condições comerciais e rebate, dados para contrato e cadastro das chaves. Não existe confirmação nesta pesquisa de contratação gratuita ou aprovação automática.

Após liberação, o responsável técnico recebe acesso à loja de teste e `consumer_key`/`consumer_secret`. A autorização da loja gera código e tokens; callback precisa ser HTTPS. O contrato de aplicativo não deve ser confundido com autorização já concedida para operar um gateway de frete Postal: confirmar esse escopo com Parcerias.

**Homologação:** testes na loja fornecida e evidências de requisições (URL, JSON e retorno), enviados pelo canal indicado na documentação. Evidências devem ser higienizadas para não expor credenciais nem dados de clientes.

Fontes:

- https://partners.tray.com.br/loja-de-aplicativos/comece-por-aqui/ponto-de-partida
- https://partners.tray.com.br/loja-de-aplicativos/comece-por-aqui/liberacao-das-chaves
- https://partners.tray.com.br/loja-de-aplicativos/autorizacao-e-autenticacao/chaves-de-acesso
- https://partners.tray.com.br/loja-de-aplicativos/homologacao/homologando-o-aplicativo
- https://developers.tray.com.br

## 5. Loja Integrada

**Solicitação de Chave de Aplicação para provedor:** https://f.nativeforms.com/solicitaco-atualizacao-chave-aplicacao — formulário indicado no artigo oficial. O extrator retornou conteúdo vazio; os campos completos do formulário não foram confirmados.

Requisitos publicados: ser provedor de solução, ter loja ativa ou de demonstração, definir sistema/finalidade/escopo, informar técnico responsável e todos os IPs de origem de produção, workers, filas e jobs. As chaves são vinculadas aos IPs cadastrados; confirmar estratégia de IPs de saída e atualização antes de integrar a infraestrutura Railway.

A solicitação é descrita como gratuita e o prazo informado é **5 a 10 dias úteis**. Integradores usam a Chave de Aplicação e a Chave de API de cada loja; o personal token do proprietário tem finalidade distinta, de integração da própria loja.

**Restrição decisiva:** o artigo de integrações informa que soluções externas de frete e pagamento não estão disponíveis pela API aberta. Receber a chave da API de pedidos não libera a Postal como opção de frete. Para essa finalidade, solicitar parceria logística e homologação específicas; a aceitação depende da plataforma.

Contatos publicados:

- `parceriaseintegracoes@lojaintegrada.com.br`: andamento da solicitação de chave.
- `integrador@lojaintegrada.com.br`: suporte técnico após recebimento da chave.
- Formulário comercial referenciado no artigo: https://forms.gle/DV3aQ67kTHnJGE958 — não substitui a solicitação da chave.

Fontes:

- https://ajuda.lojaintegrada.com.br/pt-BR/articles/5360466-como-obter-a-chave-de-aplicacao-para-integrar-com-a-loja-integrada
- https://ajuda.lojaintegrada.com.br/pt-BR/articles/924660-como-integrar-um-novo-aplicativo-a-loja
- https://api-docs.lojaintegrada.com.br/

## Dossiê Postal para os cadastros

Informações públicas localizadas em https://postalservicos.com.br/contatos, que precisam ser confirmadas como atuais pelo responsável antes de uso contratual:

- Marca: Postal Serviços.
- Site: https://postalservicos.com.br.
- Endereço divulgado: R. 14, 313 A-B, União, Parauapebas/PA, CEP 68515-000.
- Telefone divulgado: (94) 99168-3301.
- Atendimento divulgado: segunda a sexta 8h–18h; sábado 8h–12h. Confirmar se será também o horário do suporte das integrações.

**Dados posteriormente fornecidos pelo responsável:** J K POSTAL SERVICOS E TRANSPORTES, CNPJ 31.306.215/0001-69; Jedaias Torres; e-mail jedaias.torres@postalservicos.com.br. Utilizar esses dados na preparação das contas e documentos. A verificação dos dígitos do CNPJ não substitui consulta cadastral oficial.

**Dados ainda a confirmar para cadastro/contrato:** endereço fiscal; poderes do representante para cada instrumento; responsável e e-mail técnicos; contatos e horário de suporte. O telefone público não comprova quem está autorizado a aceitar termos em nome da empresa. Não foram inventados e-mails ou atribuição formal de encarregado LGPD. Políticas e pendências de revisão estão em `docs/politicas-postal-preparacao.md`.

**Preparação técnica e comercial:**

- Nome proposto do app: Postal Serviços. Categoria: logística/frete, conforme opções de cada portal.
- URL pública de apresentação e ajuda, política de privacidade/LGPD e termos de serviço específicos do produto.
- Logo nos formatos/dimensões exigidos, telas do fluxo e vídeos de instalação/homologação.
- URLs HTTPS estáveis de instalação, OAuth, tarifas, desinstalação e privacidade, implementadas e testadas antes da submissão. Não cadastrar rotas ainda inexistentes como prontas.
- Escopos mínimos e justificativas; lojas demo e usuários de teste segregados da operação real.
- Política comercial confirmada: quem cobra do comprador, quem recebe o frete, quando ocorre a contratação, reembolsos/cancelamentos, suporte e eventuais comissões de plataforma. Não copiar a regra financeira do plugin WooCommerce para outra plataforma sem conferir seu contrato.
- Credenciais devem ficar em configuração segura, fora de documentos públicos e repositório. Verificação de e-mail, MFA e eventual pagamento de inscrição ficam a cargo do titular autorizado.

**Descrição base para adaptar à submissão:** “Postal Serviços conecta lojistas a opções de frete nacional, centraliza cotações e prepara a gestão de postagens e rastreamento com identidade Postal.” Descrever por plataforma somente funções implementadas e homologadas; não anunciar emissão automática, internacional ou cobertura de todas as lojas sem comprovação.

## Limites da pesquisa

Os caminhos públicos e os bloqueios principais foram localizados. Campos posteriores ao login, formulários que exigem conta, análises cadastrais, contratos comerciais e eventuais cobranças não podem ser dados como concluídos apenas pela leitura das páginas. Os prazos e valores citados são os publicados nas fontes consultadas, sujeitos a alteração. Nenhuma conta foi criada, formulário enviado, mensagem enviada ou taxa paga nesta pesquisa.
