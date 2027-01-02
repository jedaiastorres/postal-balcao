# ConectEnvios MCP — reconciliation in Postal Balcão and White Label

## Scope (31/12/2026)
Official endpoint: https://app.conectenvios.com.br/mcp (HTTP with separate Bearer token).
Official documentation: https://app.conectenvios.com.br/integracao-ia .
Using the MCP SDK directly does not require an LLM, browser, separate worker or paid automation service.
This patch shares the read-only fallback in shipment_sync.enrichCart. Both existing flows fetch the
cart through the store API; for a package whose payment state is unknown, after the existing API
package lookup it queries get_shipment only if the mode and same-account acknowledgement are set,
the original package identifier and exact quoted amount match, and the token is distinct.
It retains only the paid boolean. No user data or token is logged; no public MCP route is added.
Explicit API state, cart ownership, customer payment requirements, permissions and commissions are unchanged.
The existing automatic label/document flow stays on the store API. The MCP does not supply
new label links or mark documents ready by itself.
There is one concurrent request across both flows in the process, a bounded deadline and failure
cooldown; no separate infrastructure, browser or retry loop. Cost impact in Railway is not yet measured.

## Activation
1. Obtain a dedicated account-read token from Assistentes de IA; never send it in chat, commit it,
   or use the store API token. Store only as a Railway secret CONECTENVIOS_MCP_TOKEN.
2. Confirm the account identity by comparing read-only package IDs, amounts and balances independently
   with the store API. Test in a controlled environment; no issue_label call.
3. After validation set CONECTENVIOS_MCP_ACCOUNT_ACK=VERIFIED_SAME_ACCOUNT and
   CONECTENVIOS_MCP_MODE=READ_ONLY. Default OFF. Revert to OFF to disable; no migration.
4. Verify both Balcão and White Label, audit logs and Railway usage. Retain existing production deployment
   until full technical and financial validation. Do not stage unrelated Railway changes.

## Payment limitation
Current MCP contract: issue_label accepts only a package created using prepare_shipment, requires
individual user confirmation and exact expected_total_cents. Provider docs set R$200/day by default
per connection and R$1,000/day per account. prepare_shipment uses the account profile sender.
No documented operation for paying an existing store-API cart automatically after Asaas was exposed.
Do not manufacture a confirmation, recreate the package, bypass the limit, or use issue_label on
an existing API package as a probe: this can debit real funds. Browser checkout stays OFF by default.
To enable automatic debit, support must confirm an official existing-cart settlement operation,
machine authorization, atomic price/identity/idempotency semantics, daily limits and cost.
Then integrate that contract behind provider_wallet_payment's existing durable claim and Asaas checks.

## Revisão 02/01/2027
A inspeção híbrida agora compartilha o enriquecimento REST/MCP antes de abrir o navegador e após tentativa de débito. Um pacote pago identificado por MCP read-only impede nova abertura/clique; qualquer divergência entre o estado do carrinho e o pacote bloqueia o pagamento. O MCP não substitui estado explícito REST. Testes isolados incluem transições pagas e conflito, sem rede de cobrança.

O domínio atual confirmado é `https://postal-balcao-production.up.railway.app/`. O token MCP dedicado está selado e pendente no Railway, não ativado. O patch do ambiente contém alterações não relacionadas e não deve ser aceito em conjunto. Não houve débito ou implantação. Continuam pendentes contrato do provedor para débito automático de carrinho existente, sessão autorizada e teste Chromium integrado, validação do token no ambiente e medição de consumo antes de habilitar LIVE.
