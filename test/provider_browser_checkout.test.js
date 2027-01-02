"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {inspectPage,inspectApi,createBrowserAdapter,createHybridCheckout,safeCents,config}=require("../provider_browser_checkout");
const cartId="190311",account="POSTAL TESTE",price=20060;
function fixture({wrongAccount=false,wrongPrice=false,duplicate=false,redirect=false,noFunds=false,disabled=false}={}){
 let clicks=0,url="";
 const control=(present=true,extra={})=>({count:async()=>present?1:0,isVisible:async()=>present,isEnabled:async()=>!disabled,...extra});
 const label="PAGAR COM CRÉDITOS · R$ "+(wrongPrice?"201,60":"200,60");
 const page={goto:async target=>{url=redirect?"https://app.conectenvios.com.br/login":target;},url:()=>url,
 getByText:(s)=>control(s===account?!wrongAccount:s==="Seus créditos cobrem o total. Nenhuma cobrança extra."?!noFunds:true),
 getByRole:(_,opts)=>control(opts.name.test(label),{count:async()=>opts.name.test(label)?(duplicate?2:1):0,innerText:async()=>label,click:async()=>{clicks++;}})};
 return {page,clicks:()=>clicks};
}
const provider=(opts={})=>async(path)=>{
 if(path==="/user/balance")return {data:{balance:opts.balance??"3332.81"}};
 return {data:{id:opts.id??cartId,packages:opts.packages??[{id:123,cart_id:cartId,postal_service_price:200.60}],...(opts.paid===undefined?{}:{paid:opts.paid})}};
};
const budgetEnv={CONECTENVIOS_BROWSER_BUDGET_START:"2026-12-09T15:03:51Z",CONECTENVIOS_BROWSER_BUDGET_END:"2027-01-09T15:03:51Z",CONECTENVIOS_BROWSER_BUDGET_SECONDS:"1200"};
function fakePool({admit=true}={}){const client={query:async sql=>({rows:sql.includes("pg_try_advisory_lock")?[{locked:true}]:sql.includes("INSERT INTO conectenvios_browser_budget")&&admit?[{reserved_seconds:120}]:[]}),release(){}};return {query:async()=>({rows:[]}),connect:async()=>client};}
const input={cartId,packageIds:["123"],expectedTotalCents:price,accountScope:"postal-conectenvios",source:"BALCAO",orderId:"test-1",paidAt:"2026-12-30T12:00:00Z",customerPaymentConfirmed:true,isSimulation:false};
test("centavos estritos e modo desativado por padrão",()=>{
 assert.equal(safeCents("200.60"),price);for(const x of ["200.601","R$ 200,60","1e2",null,-1])assert.equal(safeCents(x),null);
 assert.equal(config({CONECTENVIOS_BROWSER_MODE:"LIVE"}).mode,"OFF");
});
test("navegador: somente um clique no carrinho, preço e conta corretos",async()=>{
 const f=fixture();await inspectPage(f.page,cartId,price,account);assert.equal(f.clicks(),0);
 await inspectPage(f.page,cartId,price,account,{click:true});assert.equal(f.clicks(),1);
});
for(const condition of ["wrongAccount","wrongPrice","duplicate","redirect","noFunds","disabled"]){
 test("navegador bloqueia "+condition,async()=>{
  const f=fixture({[condition]:true});await assert.rejects(inspectPage(f.page,cartId,price,account,{click:true}));assert.equal(f.clicks(),0);
 });
}
test("API de leitura: total, saldo, IDs e estado explícito",async()=>{
 const c=await inspectApi(provider({paid:true}),cartId);
 assert.deepEqual(c,{cartId,packageIds:["123"],totalCents:price,balanceCents:333281,paymentState:"PAID"});
});
test("API rejeita carrinho divergente, pacote alheio e pagamento parcial",async()=>{
 for(const options of [{id:"1"},{packages:[{id:1,cart_id:2,postal_service_price:200.6}]},{packages:[{id:1,paid:true,postal_service_price:100},{id:2,paid:false,postal_service_price:100.6}]}])
  await assert.rejects(inspectApi(provider(options),cartId));
});
test("MCP de leitura impede abertura e clique para pacote ja pago",async()=>{
 let opens=0,calls=0;
 const api=async(path,options)=>{
  assert.equal(options.method,"GET");
  if(path==="/package/123")return {data:{id:123,cart_id:cartId}};
  return provider()(path);
 };
 const mcp=async p=>{calls++;assert.equal(p.id,123);return {paid:true};};
 const adapter=createBrowserAdapter({provider:api,account,mcp,openSession:async()=>{opens++;throw Error("unexpected");}});
 assert.equal((await adapter.preflight(input)).paymentState,"PAID");
 await adapter.payExistingCart(input);
 assert.equal(calls,2);assert.equal(opens,0);
});
test("MCP detecta conflito entre carrinho nao pago e pacote pago; REST explicito prevalece",async()=>{
 let calls=0;
 const mcp=async()=>{calls++;return {paid:true};};
 const api=async(path,options)=>{
  assert.equal(options.method,"GET");
  if(path==="/package/123")return {data:{id:123,cart_id:cartId}};
  return provider({paid:false})(path);
 };
 await assert.rejects(inspectApi(api,cartId,{mcp}),/PARTIAL_PAYMENT/);
 assert.equal(calls,1);
 const explicit=provider({paid:false,packages:[{id:123,cart_id:cartId,postal_service_price:price/100,paid:false}]});
 assert.equal((await inspectApi(explicit,cartId,{mcp})).paymentState,"UNPAID");
 assert.equal(calls,1);
});
test("DRY_RUN: confirma tela sem clicar, sem criar tentativa ou alterar saldo",async()=>{
 const f=fixture();const h=createHybridCheckout({pool:fakePool(),provider:provider(),env:{...budgetEnv,CONECTENVIOS_BROWSER_MODE:"DRY_RUN",CONECTENVIOS_BROWSER_FROM:"2026-12-30T00:00:00Z",CONECTENVIOS_BROWSER_ACCOUNT:account},openSession:async()=>({page:f.page,close:async()=>{}})});
 await h.init();assert.deepEqual(await h.process(input),{status:"DRY_RUN_READY"});
 for(const delta of [{customerPaymentConfirmed:false},{isSimulation:true},{paidAt:"2026-12-29T23:00:00Z"}])assert.equal((await h.process({...input,...delta})).status,"INELIGIBLE");
 assert.equal((await h.process({...input,expectedTotalCents:price+1})).status,"REVIEW");
 assert.equal((await h.process({...input,packageIds:["999"]})).status,"REVIEW");assert.equal(f.clicks(),0);
});

test("DRY_RUN: orçamento esgotado impede abertura de Chromium",async()=>{
 let opened=0;
 const h=createHybridCheckout({pool:fakePool({admit:false}),provider:provider(),env:{...budgetEnv,CONECTENVIOS_BROWSER_MODE:"DRY_RUN",CONECTENVIOS_BROWSER_FROM:"2026-12-30T00:00:00Z",CONECTENVIOS_BROWSER_ACCOUNT:account},openSession:async()=>{opened++;throw Error("unexpected");}});
 await h.init();assert.deepEqual(await h.process(input),{status:"BUDGET_EXHAUSTED"});assert.equal(opened,0);
});
test("LIVE sem aceite financeiro e janela de orçamento permanece bloqueado",async()=>{
 const h=createHybridCheckout({pool:fakePool(),provider:provider(),env:{CONECTENVIOS_BROWSER_MODE:"LIVE",CONECTENVIOS_BROWSER_LIVE_ACK:"VERIFIED_PROVIDER_AND_SESSION",CONECTENVIOS_BROWSER_FROM:"2026-12-30T00:00:00Z",CONECTENVIOS_BROWSER_ACCOUNT:account},openSession:async()=>{throw Error("unexpected");}});
 await h.init();assert.equal(h.enabled,false);assert.equal((await h.process(input)).status,"DISABLED");
});

